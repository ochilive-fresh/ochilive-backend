const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const [videos, roomPosts] = await Promise.all([
    prisma.video.findMany({
      select: { id: true, title: true, thumbnailUrl: true, optimizedThumbnailUrl: true },
    }),
    prisma.roomPost.findMany({
      select: { id: true, thumbnailUrl: true, mediaType: true },
    }).catch(() => []),
  ]);

  const missingVideos = videos.filter((post) =>
    post.thumbnailUrl?.trim() === '' && post.optimizedThumbnailUrl?.trim() === ''
  );
  const missingRoomPosts = roomPosts.filter((post) =>
    post.mediaType === 'video' && post.thumbnailUrl?.trim() === ''
  );

  console.log(JSON.stringify({
    videoPosts: videos.length,
    videosWithoutPoster: missingVideos.length,
    roomVideoPosts: roomPosts.length,
    roomVideosWithoutPoster: missingRoomPosts.length,
  }, null, 2));

  if (missingVideos.length) {
    console.log('\nVideo posts without poster:');
    missingVideos.forEach((post) => console.log(`${post.id}\t${post.title || '(untitled)'}`));
  }
  if (missingRoomPosts.length) {
    console.log('\nRoom video posts without poster:');
    missingRoomPosts.forEach((post) => console.log(post.id));
  }
}

main()
  .finally(() => prisma.$disconnect())
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
