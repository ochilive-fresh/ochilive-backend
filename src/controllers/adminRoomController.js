const {
  listAdminRoomSummaries, listAdminRoomPosts, getRoomDefinition, setRoomActive,
  adjustRoomPostLikes, setRoomPostHidden, setRoomPostPinned, deleteRoomPost, findRoomPostRaw,
  findWinningContestForPost, markContestWinnerPostDeleted, setContestWinnerDisqualified,
} = require('../services/roomStore');
const { logAdminAction } = require('./adminController');

const handleError = (res, error, fallback) => {
  console.error(fallback, error.message);
  return res.status(500).json({ message: fallback });
};

exports.listCommunityRooms = async (req, res) => {
  try {
    const rooms = await listAdminRoomSummaries();
    return res.json({ rooms });
  } catch (error) {
    return handleError(res, error, 'Unable to load community rooms right now.');
  }
};

exports.updateCommunityRoom = async (req, res) => {
  try {
    const roomKey = String(req.params.roomKey || '').trim();
    const active = Boolean(req.body?.active);
    const existing = await getRoomDefinition(roomKey);
    if (!existing) return res.status(404).json({ message: 'Room not found.' });
    if (existing.active === active) return res.json({ room: existing });
    const room = await setRoomActive(roomKey, active);
    if (!room) return res.status(500).json({ message: 'Unable to update that room.' });
    await logAdminAction(req, {
      targetType: 'community_room',
      targetId: roomKey,
      action: active ? 'room_enabled' : 'room_disabled',
      previousValue: existing.active ? 1 : 0,
      newValue: active ? 1 : 0,
      details: { roomKey, label: existing.label },
    });
    return res.json({ room });
  } catch (error) {
    return handleError(res, error, 'Unable to update that room right now.');
  }
};

exports.listCommunityRoomPosts = async (req, res) => {
  try {
    const roomKey = String(req.params.roomKey || '').trim();
    const definition = await getRoomDefinition(roomKey);
    if (!definition) return res.status(404).json({ message: 'Room not found.' });
    const result = await listAdminRoomPosts(roomKey, {
      q: req.query.q,
      sort: req.query.sort,
      filter: req.query.filter,
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.json({ room: definition, ...result });
  } catch (error) {
    return handleError(res, error, 'Unable to load room posts right now.');
  }
};

exports.adjustCommunityPostLikes = async (req, res) => {
  try {
    const postId = String(req.params.postId || '').trim();
    const mode = String(req.body?.mode || '').trim();
    const amount = req.body?.amount;
    if (!['add', 'remove', 'set'].includes(mode)) {
      return res.status(400).json({ message: 'Mode must be one of: add, remove, set.' });
    }
    const result = await adjustRoomPostLikes(postId, { mode, amount });
    if (result.error === 'not_found') return res.status(404).json({ message: 'Post not found.' });
    if (result.error === 'invalid_amount') {
      return res.status(400).json({ message: 'Enter a valid whole number of likes (0 or more).' });
    }
    if (result.error === 'negative_result') {
      return res.status(400).json({ message: `Cannot remove that many likes. The post only has ${result.previous} likes.` });
    }
    await logAdminAction(req, {
      targetType: 'room_post',
      targetId: postId,
      action: 'adjust_likes',
      metric: 'likes',
      previousValue: result.previousLikes,
      newValue: result.newLikes,
      details: {
        roomKey: result.roomKey,
        mode,
        requestedAmount: Number(amount),
        appliedDelta: result.delta,
        genuineLikes: result.genuineLikes,
        adminLikes: result.adminLikes,
      },
    });
    return res.json({ post: result.post, previousLikes: result.previousLikes, newLikes: result.newLikes });
  } catch (error) {
    return handleError(res, error, 'Unable to adjust likes right now.');
  }
};

// GET /admin/community-rooms/posts/:postId/winning-win — lets the admin UI ask
// "this is a contest winner, disqualify too?" before deleting or hiding.
exports.getPostWinningWin = async (req, res) => {
  try {
    const postId = String(req.params.postId || '').trim();
    const win = await findWinningContestForPost(postId);
    if (!win) return res.json({ win: null });
    return res.json({
      win: {
        id: win.id,
        room: win.room,
        weekStart: win.weekStart,
        weekEnd: win.weekEnd,
        userId: win.userId,
        userName: win.userName,
        userUsername: win.userUsername,
        prizeAmount: Number(win.prizeAmount || 0),
        disqualified: Boolean(win.disqualified),
        postDeletedAt: win.postDeletedAt || null,
      },
    });
  } catch (error) {
    return handleError(res, error, 'Unable to check that post right now.');
  }
};

const parseDisqualify = (body) => ({
  disqualify: body?.disqualify === true,
  reason: String(body?.disqualifyReason || '').trim().slice(0, 300),
});

exports.setCommunityPostHidden = async (req, res) => {
  try {
    const postId = String(req.params.postId || '').trim();
    const hidden = Boolean(req.body?.hidden);
    const { disqualify, reason } = parseDisqualify(req.body);
    const existing = await findRoomPostRaw(postId);
    if (!existing) return res.status(404).json({ message: 'Post not found.' });
    const winningWin = await findWinningContestForPost(postId);
    if (disqualify && winningWin && !winningWin.disqualified && reason.length < 3) {
      return res.status(400).json({ message: 'Enter a short reason for disqualifying the win.' });
    }
    const post = await setRoomPostHidden(postId, hidden);
    let disqualifiedWin = null;
    if (winningWin && !winningWin.disqualified && disqualify) {
      disqualifiedWin = await setContestWinnerDisqualified(winningWin.id, { reason, by: `admin:${req.user?.id || ''}` });
    }
    await logAdminAction(req, {
      targetType: 'room_post',
      targetId: postId,
      action: hidden ? 'post_hidden' : 'post_unhidden',
      details: {
        roomKey: existing.roomKey,
        creatorId: existing.creatorId,
        isWinningPost: Boolean(winningWin),
        winnerId: winningWin?.id || '',
        disqualifiedWinId: disqualifiedWin?.id || '',
      },
    });
    if (disqualifiedWin) {
      await logAdminAction(req, {
        targetType: 'contest_winner',
        targetId: disqualifiedWin.id,
        action: 'contest_win_disqualified',
        details: { postId, reason, hidden },
      });
    }
    return res.json({ post, winningPost: Boolean(winningWin), disqualifiedWin: disqualifiedWin ? { id: disqualifiedWin.id } : null });
  } catch (error) {
    return handleError(res, error, 'Unable to update that post right now.');
  }
};

exports.setCommunityPostPinned = async (req, res) => {
  try {
    const postId = String(req.params.postId || '').trim();
    const pinned = Boolean(req.body?.pinned);
    const existing = await findRoomPostRaw(postId);
    if (!existing) return res.status(404).json({ message: 'Post not found.' });
    const post = await setRoomPostPinned(postId, pinned);
    await logAdminAction(req, {
      targetType: 'room_post',
      targetId: postId,
      action: pinned ? 'post_pinned' : 'post_unpinned',
      details: { roomKey: existing.roomKey, creatorId: existing.creatorId },
    });
    return res.json({ post });
  } catch (error) {
    return handleError(res, error, 'Unable to update that post right now.');
  }
};

exports.deleteCommunityPost = async (req, res) => {
  try {
    const postId = String(req.params.postId || '').trim();
    const { disqualify, reason } = parseDisqualify(req.body);
    const existing = await findRoomPostRaw(postId);
    if (!existing) return res.status(404).json({ message: 'Post not found.' });
    const winningWin = await findWinningContestForPost(postId);
    if (disqualify && winningWin && !winningWin.disqualified && reason.length < 3) {
      return res.status(400).json({ message: 'Enter a short reason for disqualifying the win.' });
    }
    // Stamp the win BEFORE deleting: the FK SET NULL clears postId on delete.
    if (winningWin) {
      await markContestWinnerPostDeleted(postId, `admin:${req.user?.id || ''}`);
    }
    const removed = await deleteRoomPost(postId);
    if (!removed) return res.status(404).json({ message: 'Post not found.' });
    let disqualifiedWin = null;
    if (winningWin && !winningWin.disqualified && disqualify) {
      disqualifiedWin = await setContestWinnerDisqualified(winningWin.id, { reason, by: `admin:${req.user?.id || ''}` });
    }
    await logAdminAction(req, {
      targetType: 'room_post',
      targetId: postId,
      action: 'post_deleted',
      details: {
        roomKey: removed.roomKey,
        creatorId: existing.creatorId,
        likes: existing.likes,
        comments: Array.isArray(existing.comments) ? existing.comments.length : 0,
        isWinningPost: Boolean(winningWin),
        winnerId: winningWin?.id || '',
        disqualifiedWinId: disqualifiedWin?.id || '',
      },
    });
    if (disqualifiedWin) {
      await logAdminAction(req, {
        targetType: 'contest_winner',
        targetId: disqualifiedWin.id,
        action: 'contest_win_disqualified',
        details: { postId, reason, deletedByOwner: false },
      });
    }
    return res.json({ success: true, winningPost: Boolean(winningWin), disqualifiedWin: disqualifiedWin ? { id: disqualifiedWin.id } : null });
  } catch (error) {
    return handleError(res, error, 'Unable to delete that post right now.');
  }
};
