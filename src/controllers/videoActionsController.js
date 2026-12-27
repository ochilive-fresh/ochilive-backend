const { randomUUID } = require('crypto');
const prisma = require('../db/prisma');
const { toggleSavedVideo, getSavedVideoIds } = require('../services/savedStore');
const { findVideoById, deleteVideoById, updateLikeState, addCommentToVideo, updateVideoCaption } = require('../services/videoStore');
const { createNotification } = require('../services/notificationStore');
const { recordVideoWatch: persistVideoWatch } = require('../services/userStore');
const { publicPostWhere } = require('../utils/deadMedia');

const findVideoOr404 = async (id) => {
  const video = await findVideoById(id);
  if (!video) {
    const error = new Error('Video not found');
    error.status = 404;
    throw error;
  }
  return video;
};

const formatVideo = (video) => ({
  id: (video._id || video.id)?.toString?.() || video.id,
  creatorId: video.creatorId,
  title: video.title,
  creatorName: video.creatorName,
  category: video.category,
  description: video.description,
  mediaUrl: video.mediaUrl,
  thumbnailUrl: video.thumbnailUrl,
  views: Number(video.views || 0),
  likes: Number(video.likes || 0),
  comments: Number(video.comments || 0),
  shares: Number(video.shares || 0),
  isPinned: video.isPinned === true,
  likedBy: Array.isArray(video.likedBy) ? video.likedBy : [],
  commentThread: Array.isArray(video.commentThread) ? video.commentThread.map((comment) => ({
    ...comment,
    commentId: comment.commentId || comment._id?.toString?.(),
    parentCommentId: comment.parentCommentId || null,
  })) : [],
  allowComments: video.allowComments !== false,
  type: video.type,
  createdAt: video.createdAt ? new Date(video.createdAt).toISOString() : undefined,
});

const incrementViews = async (req, res) => {
  try {
    try {
      const video = await prisma.video.update({
        where: { id: String(req.params.id) },
        data: { views: { increment: 1 } },
      });
      return res.json(formatVideo(video));
    } catch (error) {
      if (error.code === 'P2025') return res.status(404).json({ message: 'Video not found.' });
      throw error;
    }
  } catch (error) {
    console.error('incrementViews error:', error.message);
    return res.status(500).json({ message: 'Unable to update view count.' });
  }
};

const recordVideoWatch = async (req, res) => {
  try {
    const videoId = String(req.params.id || '');
    let video;
    try {
      video = await findVideoOr404(videoId);
    } catch (error) {
      if (error.status !== 404) throw error;
      const roomPost = await prisma.roomPost.findUnique({ where: { id: videoId }, select: { id: true } });
      if (!roomPost) throw error;
      return res.json({ watched: true, roomPost: true, completed: false });
    }
    const viewerId = String(req.user?.id || '');
    const followingIds = Array.isArray(req.user?.followingIds) ? req.user.followingIds.map(String) : [];
    const creatorId = String(video.creatorId || '');
    const canView = video.status === 'published' && (
      video.visibility === 'public'
      || (video.visibility === 'followers' && followingIds.includes(creatorId))
      || (video.visibility === 'private' && creatorId === viewerId)
    );
    if (!canView) return res.status(404).json({ message: 'Video not found.' });

    const completed = req.body?.completed === true;
    const user = await persistVideoWatch(viewerId, videoId, completed);
    if (!user) return res.status(401).json({ message: 'Authentication required.' });
    return res.json({
      watched: true,
      completed: (user.completedVideoIds || []).map(String).includes(videoId),
      lastViewedVideoId: user.lastViewedVideoId,
    });
  } catch (error) {
    if (error.status === 404) return res.status(404).json({ message: 'Video not found.' });
    console.error('recordVideoWatch error:', error.message);
    return res.status(500).json({ message: 'Unable to save watch history.' });
  }
};

const recordSeenPosts = async (req, res) => {
  try {
    const postIds = Array.isArray(req.body?.postIds)
      ? [...new Set(req.body.postIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 500)
      : [];
    if (!postIds.length) return res.json({ success: true, count: 0 });

    const userId = String(req.user?.id || '');
    await prisma.seenPost.createMany({
      data: postIds.map((postId) => ({ userId, postId })),
      skipDuplicates: true,
    });
    try {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { watchedVideos: true } });
      if (user) {
        const merged = [...new Set([...(user.watchedVideos || []).map(String), ...postIds])].slice(-5000);
        await prisma.user.update({ where: { id: userId }, data: { watchedVideos: merged } });
      }
    } catch (watchError) {
      console.error('recordSeenPosts watch-history update error:', watchError.message);
    }
    return res.json({ success: true, count: postIds.length });
  } catch (error) {
    console.error('recordSeenPosts error:', error.message);
    return res.status(500).json({ message: 'Unable to save seen posts.' });
  }
};

const deleteVideoPost = async (req, res) => {
  try {
    const videoId = String(req.params.id || '');
    const video = await findVideoById(videoId);
    if (!video) return res.status(404).json({ message: 'Post not found.' });
    if (String(video.creatorId || '') !== String(req.user.id || '')) {
      return res.status(403).json({ message: 'You can only delete posts you created.' });
    }

    await deleteVideoById(videoId);
    await prisma.reshare.deleteMany({ where: { postId: videoId } });
    return res.json({ deleted: true, id: videoId, message: 'Post deleted.' });
  } catch (error) {
    console.error('deleteVideoPost error:', error.message);
    return res.status(500).json({ message: 'Unable to delete this post.' });
  }
};

const updateVideoPost = async (req, res) => {
  try {
    const videoId = String(req.params.id || '');
    const video = await findVideoById(videoId);
    if (!video) return res.status(404).json({ message: 'Post not found.' });
    if (String(video.creatorId || '') !== String(req.user.id || '')) {
      return res.status(403).json({ message: 'You can only edit posts you created.' });
    }
    const caption = String(req.body.caption ?? req.body.description ?? '').trim();
    if (caption.length > 500) return res.status(400).json({ message: 'Caption must be 500 characters or fewer.' });

    const updated = await updateVideoCaption(videoId, caption);
    return res.json({ updated: true, post: formatVideo(updated), message: 'Caption updated.' });
  } catch (error) {
    console.error('updateVideoPost error:', error.message);
    return res.status(500).json({ message: 'Unable to update this post.' });
  }
};

const likeVideo = async (req, res) => {
  try {
    const video = await findVideoOr404(req.params.id);
    const updated = await updateLikeState(video.id || video._id, req.user.id);
    if (!updated) return res.status(404).json({ message: 'Video not found.' });

    if (updated.liked) {
      await createNotification({ recipientId: updated.creatorId, actorId: req.user.id, actorName: req.user.name, actorUsername: req.user.username, actorProfilePictureUrl: req.user.profilePictureUrl, type: 'like', videoId: updated.id, videoTitle: updated.title });
    }
    return res.json({ ...formatVideo(updated), liked: updated.liked, message: updated.liked ? 'Video liked.' : 'Like removed.' });
  } catch (error) {
    if (error.status === 404) return res.status(404).json({ message: 'Video not found.' });
    console.error('likeVideo error:', error.message);
    return res.status(500).json({ message: 'Unable to like the video.' });
  }
};

const commentOnVideo = async (req, res) => {
  const { comment, parentCommentId } = req.body || {};
  const cleanedComment = String(comment || '').trim();
  if (!cleanedComment) {
    return res.status(400).json({ message: 'Comment text is required.' });
  }

  try {
    const video = await findVideoOr404(req.params.id);
    if (video.allowComments === false) {
      return res.status(403).json({ message: 'Comments are disabled for this post.' });
    }

    const thread = Array.isArray(video.commentThread) ? video.commentThread : [];
    const parent = parentCommentId
      ? thread.find((entry) => String(entry.commentId || entry._id) === String(parentCommentId) && !entry.parentCommentId)
      : null;
    if (parentCommentId && !parent) {
      return res.status(404).json({ message: 'The comment you are replying to could not be found.' });
    }

    const commentEntry = {
      commentId: randomUUID(),
      parentCommentId: parent?.commentId || parent?._id?.toString?.() || null,
      userId: req.user.id,
      userName: req.user.name || req.user.username || 'Creator',
      userUsername: req.user.username || '',
      userProfilePictureUrl: req.user.profilePictureUrl || '',
      text: cleanedComment,
      createdAt: new Date(),
    };

    const updated = await addCommentToVideo(video.id || video._id, commentEntry);
    await createNotification({ recipientId: updated.creatorId, actorId: req.user.id, actorName: req.user.name, actorUsername: req.user.username, actorProfilePictureUrl: req.user.profilePictureUrl, type: 'comment', videoId: updated.id || updated._id?.toString?.(), videoTitle: updated.title, comment: cleanedComment, commentId: commentEntry.commentId });

    return res.status(201).json({
      message: 'Comment created successfully.',
      comment: commentEntry,
      video: formatVideo(updated),
    });
  } catch (error) {
    if (error.status === 404) return res.status(404).json({ message: 'Video not found.' });
    console.error('commentOnVideo error:', error.message);
    return res.status(500).json({ message: 'Unable to comment on the video.' });
  }
};

const reshareVideo = async (req, res) => {
  try {
    const video = await findVideoOr404(req.params.id);
    const postId = String(video.id || video._id);
    await prisma.reshare.upsert({
      where: { userId_postId: { userId: String(req.user.id), postId } },
      update: {},
      create: { userId: String(req.user.id), postId },
    });
    const reshared = await prisma.video.update({
      where: { id: postId },
      data: { shares: { increment: 1 } },
    });
    await createNotification({ recipientId: video.creatorId, actorId: req.user.id, actorName: req.user.name, actorUsername: req.user.username, actorProfilePictureUrl: req.user.profilePictureUrl, type: 'reshare', videoId: postId, videoTitle: video.title });

    return res.json({
      message: 'Post reshared.',
      reshared: true,
      video: formatVideo(reshared),
    });
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.message || 'Unable to reshare video.' });
  }
};

const toggleSaveVideo = async (req, res) => {
  try {
    const video = await findVideoOr404(req.params.id);
    const result = await toggleSavedVideo(req.user.id, req.params.id);
    if (result.saved) await createNotification({ recipientId: video.creatorId, actorId: req.user.id, actorName: req.user.name, actorUsername: req.user.username, actorProfilePictureUrl: req.user.profilePictureUrl, type: 'save', videoId: video.id || video._id?.toString(), videoTitle: video.title });
    return res.json({ ...result, video: formatVideo(video) });
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.message || 'Unable to save video.' });
  }
};

const getSavedVideos = async (req, res) => {
  try {
    const ids = await getSavedVideoIds(req.user.id);
    const videos = await prisma.video.findMany({
      where: { id: { in: ids.map(String) }, status: 'published', ...publicPostWhere() },
    });
    return res.json(videos.map(formatVideo));
  } catch (error) {
    console.error('getSavedVideos error:', error.message);
    return res.status(500).json({ message: 'Unable to load saved videos.' });
  }
};

module.exports = {
  incrementViews,
  recordVideoWatch,
  recordSeenPosts,
  deleteVideoPost,
  updateVideoPost,
  likeVideo,
  commentOnVideo,
  reshareVideo,
  toggleSaveVideo,
  getSavedVideos,
};
