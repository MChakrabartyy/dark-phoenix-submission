import { env } from "~/env";
import { inngest } from "./client";
import { db } from "~/server/db";
import {
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";

const modalHeaders = {
  "Content-Type": "application/json",
  "Modal-Key": env.MODAL_PROXY_KEY,
  "Modal-Secret": env.MODAL_PROXY_SECRET,
};

export const processVideo = inngest.createFunction(
  {
    id: "process-video",
    retries: 1,
    concurrency: {
      limit: 1,
      key: "event.data.userId",
    },
  },
  { event: "process-video-events" },
  async ({ event, step }) => {
    const { uploadedFileId } = event.data as {
      uploadedFileId: string;
      userId: string;
    };

    try {
      const { userId, credits, approved, s3Key, sourceUrl } = await step.run(
        "check-credits",
        async () => {
          const uploadedFile = await db.uploadedFile.findUniqueOrThrow({
            where: {
              id: uploadedFileId,
            },
            select: {
              user: {
                select: {
                  id: true,
                  credits: true,
                  approved: true,
                },
              },
              s3Key: true,
              sourceUrl: true,
            },
          });

          return {
            userId: uploadedFile.user.id,
            credits: uploadedFile.user.credits,
            approved: uploadedFile.user.approved,
            s3Key: uploadedFile.s3Key,
            sourceUrl: uploadedFile.sourceUrl,
          };
        },
      );

      if (!approved) throw new Error("This account is not approved");

      if (credits > 0) {
        await step.run("set-status-processing", async () => {
          await db.uploadedFile.update({
            where: {
              id: uploadedFileId,
            },
            data: {
              status: "processing",
            },
          });
        });

        // YouTube-sourced rows have no bytes in S3 yet - download them
        // server-side first. Runs here (not in the server action) because
        // long downloads would exceed Vercel's serverless timeout, while
        // step.fetch offloads the wait to Inngest. Skipped when the object
        // already exists (idempotent retries/replays).
        if (sourceUrl) {
          const alreadyInS3 = await step.run("check-video-in-s3", () =>
            s3ObjectExists(s3Key),
          );

          if (!alreadyInS3) {
            const downloadResponse = await step.fetch(env.YOUTUBE_DOWNLOAD_ENDPOINT, {
              method: "POST",
              body: JSON.stringify({ url: sourceUrl, s3_key: s3Key }),
              headers: modalHeaders,
            });

            // Without a video there is nothing to process, so don't start the GPU.
            if (!downloadResponse.ok) {
              throw new Error(
                `download_youtube endpoint returned ${downloadResponse.status}`,
              );
            }
          }
        }

        const processResponse = await step.fetch(env.PROCESS_VIDEO_ENDPOINT, {
          method: "POST",
          body: JSON.stringify({ s3_key: s3Key }),
          headers: modalHeaders,
        });

        // step.fetch resolves on any HTTP status - without this check a 5xx
        // from the backend would fall through and mark the row "processed"
        // with zero clips instead of "failed".
        if (!processResponse.ok) {
          throw new Error(
            `process_video endpoint returned ${processResponse.status}`,
          );
        }

        const { clipsFound } = await step.run(
          "create-clips-in-db",
          async () => {
            const folderPrefix = s3Key.split("/")[0]!;

            const allKeys = await listS3ObjectsByPrefix(folderPrefix);

            const clipKeys = allKeys.filter(
              (key): key is string =>
                key !== undefined && !key.endsWith("original.mp4"),
            );

            if (clipKeys.length > 0) {
              await db.clip.createMany({
                data: clipKeys.map((clipKey) => ({
                  s3Key: clipKey,
                  uploadedFileId,
                  userId,
                })),
              });
            }

            return { clipsFound: clipKeys.length };
          },
        );

        await step.run("deduct-credits", async () => {
          await db.user.update({
            where: {
              id: userId,
            },
            data: {
              credits: {
                decrement: Math.min(credits, clipsFound),
              },
            },
          });
        });

        await step.run("set-status-processed", async () => {
          await db.uploadedFile.update({
            where: {
              id: uploadedFileId,
            },
            data: {
              status: "processed",
            },
          });
        });
      } else {
        await step.run("set-status-no-credits", async () => {
          await db.uploadedFile.update({
            where: {
              id: uploadedFileId,
            },
            data: {
              status: "no credits",
            },
          });
        });
      }
    } catch (error: unknown) {
      await db.uploadedFile.update({
        where: {
          id: uploadedFileId,
        },
        data: {
          status: "failed",
        },
      });
    }
  },
);

async function s3ObjectExists(key: string) {
  const s3Client = new S3Client({
    region: env.AWS_REGION,
    credentials: {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    },
  });

  try {
    await s3Client.send(
      new HeadObjectCommand({ Bucket: env.S3_BUCKET_NAME, Key: key }),
    );
    return true;
  } catch {
    return false;
  }
}

async function listS3ObjectsByPrefix(prefix: string) {
  const s3Client = new S3Client({
    region: env.AWS_REGION,
    credentials: {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    },
  });

  const listCommand = new ListObjectsV2Command({
    Bucket: env.S3_BUCKET_NAME,
    Prefix: prefix,
  });

  const response = await s3Client.send(listCommand);
  return response.Contents?.map((item) => item.Key).filter(Boolean) ?? [];
}
