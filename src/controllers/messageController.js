const crypto = require('crypto');
const prisma = require('../db/prisma');
const { findById: findUserById } = require('../services/userStore');

// Helper: Generate conversation ID
const generateConversationId = (userId1, userId2) => {
  const sorted = [userId1, userId2].sort();
  return crypto.createHash('md5').update(sorted.join('-')).digest('hex');
};

// Helper: Check if user A follows user B
const isFollowing = (followerIds, targetUserId) => {
  return followerIds.includes(targetUserId);
};

// Helper: Determine message inbox type based on rules
const determineInboxType = (senderAccountType, receiverAccountType, senderFollowsReceiver) => {
  // Rule 1: Comedian to Comedian = connections (direct)
  if (senderAccountType === 'comedian' && receiverAccountType === 'comedian') {
    return 'connections';
  }

  // Rule 2: If sender follows receiver = messages (direct)
  if (senderFollowsReceiver) {
    return 'messages';
  }

  // Rule 3: Non-follower message = requests
  return 'requests';
};

const CONVERSATION_JSON_FIELDS = ['participants', 'inboxTypes', 'isAccepted', 'typingIndicators', 'muteNotifications'];

const updateConversation = async (conversation, extra = {}) => {
  const data = {};
  for (const field of CONVERSATION_JSON_FIELDS) {
    if (conversation[field] !== undefined) data[field] = conversation[field];
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) data[key] = value;
  }
  return prisma.conversation.update({ where: { id: conversation.id }, data });
};

const jsonPath = (field, key, value) => ({ [field]: { path: [key], equals: value } });

// Send Message
exports.sendMessage = async (req, res) => {
  try {
    const rawReceiverId = String(req.body?.receiverId || '').trim();
    const rawText = req.body?.text;
    const rawMediaUrl = typeof req.body?.mediaUrl === 'string' ? req.body.mediaUrl.trim() : '';
    const rawMediaType = typeof req.body?.mediaType === 'string' ? req.body.mediaType.trim() : '';
    const rawReplyTo = typeof req.body?.replyTo === 'string' ? req.body.replyTo.trim() : '';
    const senderId = req.user.id;
    const normalizedText = typeof rawText === 'string' ? rawText.trim() : '';
    const normalizedMediaUrl = rawMediaUrl;
    const normalizedMediaType = ['image', 'video', 'audio'].includes(rawMediaType) ? rawMediaType : '';

    if (!rawReceiverId || (!normalizedText && !normalizedMediaUrl)) {
      return res.status(400).json({ message: 'Recipient and message content are required before sending.' });
    }

    if (normalizedText.length > 2000) {
      return res.status(400).json({ message: 'Messages must be 2000 characters or fewer.' });
    }

    // Get sender and receiver info
    const sender = await findUserById(senderId);
    const receiver = await findUserById(rawReceiverId);

    if (!sender || !receiver) {
      return res.status(404).json({ message: 'Sender or receiver not found' });
    }

    if (senderId === rawReceiverId) {
      return res.status(400).json({ message: 'Cannot message yourself' });
    }

    // Check if conversation exists
    const conversationId = generateConversationId(senderId, rawReceiverId);
    let conversation = await prisma.conversation.findUnique({ where: { conversationId } });

    // Determine inbox type based on comedian rules
    const senderFollowsReceiver = isFollowing(sender.followingIds || [], rawReceiverId);
    const inboxType = determineInboxType(sender.accountType, receiver.accountType, senderFollowsReceiver);

    // Create or update conversation
    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          conversationId,
          participants: {
            user1Id: senderId,
            user1Name: sender.name,
            user1Username: sender.username,
            user1ProfilePictureUrl: sender.profilePictureUrl,
            user1AccountType: sender.accountType,
            user2Id: rawReceiverId,
            user2Name: receiver.name,
            user2Username: receiver.username,
            user2ProfilePictureUrl: receiver.profilePictureUrl,
            user2AccountType: receiver.accountType,
          },
          inboxTypes: {
            for_user1: 'messages',
            for_user2: inboxType,
          },
          isAccepted: {
            by_user1: true,
            by_user2: inboxType === 'messages' || inboxType === 'connections',
          },
        },
      });
    } else {
      // Update inbox type if needed
      const inboxTypes = { ...(conversation.inboxTypes || {}), for_user2: inboxType };
      const isAccepted = { ...(conversation.isAccepted || {}) };
      if (inboxType === 'messages' || inboxType === 'connections') {
        isAccepted.by_user2 = true;
      }
      conversation = await updateConversation(conversation, { inboxTypes, isAccepted });
    }

    // Create message
    let replyTo = null;
    if (rawReplyTo) {
      const original = await prisma.message.findFirst({
        where: { id: rawReplyTo, conversationId },
        select: { id: true },
      });
      if (original) replyTo = original.id;
    }
    const message = await prisma.message.create({
      data: {
        conversationId,
        replyTo,
        senderId,
        senderName: sender.name,
        senderUsername: sender.username,
        senderProfilePictureUrl: sender.profilePictureUrl,
        senderAccountType: sender.accountType,
        receiverId: rawReceiverId,
        text: normalizedText,
        mediaUrl: normalizedMediaUrl,
        mediaType: normalizedMediaType,
        inbox: inboxType,
        isAccepted: inboxType === 'messages' || inboxType === 'connections',
      },
    });

    // Update conversation last message
    conversation = await updateConversation(conversation, {
      lastMessage: normalizedText ? normalizedText.substring(0, 100) : (normalizedMediaUrl ? 'Shared media' : 'Message'),
      lastMessageTime: new Date(),
      lastMessageSenderId: senderId,
    });

    res.status(201).json({
      success: true,
      message: 'Message sent successfully',
      data: {
        messageId: message.id,
        conversationId: conversation.conversationId,
        inbox: message.inbox,
      },
    });
  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ message: 'Error sending message', error: error.message });
  }
};

// Get Conversations
exports.getConversations = async (req, res) => {
  try {
    const userId = req.user.id;
    const { tab = 'all' } = req.query; // messages, requests, connections, all

    const participantOr = [
      { AND: [jsonPath('participants', 'user1Id', userId), ...(tab === 'all' ? [] : [jsonPath('inboxTypes', 'for_user1', tab)])] },
      { AND: [jsonPath('participants', 'user2Id', userId), ...(tab === 'all' ? [] : [jsonPath('inboxTypes', 'for_user2', tab)])] },
    ];
    const conversations = await prisma.conversation.findMany({
      where: { OR: participantOr },
      orderBy: [{ lastMessageTime: 'desc' }, { updatedAt: 'desc' }],
    });

    // Format conversations for frontend
    const formattedConversations = await Promise.all(conversations.map(async (conv) => {
      const isUser1 = conv.participants?.user1Id === userId;
      const inboxType = isUser1 ? conv.inboxTypes?.for_user1 : conv.inboxTypes?.for_user2;
      const isAccepted = isUser1 ? conv.isAccepted?.by_user1 : conv.isAccepted?.by_user2;
      const otherUser = isUser1
        ? {
            id: conv.participants?.user2Id,
            name: conv.participants?.user2Name,
            username: conv.participants?.user2Username,
            profilePictureUrl: conv.participants?.user2ProfilePictureUrl,
            accountType: conv.participants?.user2AccountType,
          }
        : {
            id: conv.participants?.user1Id,
            name: conv.participants?.user1Name,
            username: conv.participants?.user1Username,
            profilePictureUrl: conv.participants?.user1ProfilePictureUrl,
            accountType: conv.participants?.user1AccountType,
          };

      const unreadCount = await prisma.message.count({
        where: {
          conversationId: conv.conversationId,
          receiverId: userId,
          isRead: false,
        },
      });

      return {
        conversationId: conv.conversationId,
        otherUser,
        lastMessage: conv.lastMessage,
        lastMessageTime: conv.lastMessageTime,
        lastMessageSenderId: conv.lastMessageSenderId,
        inboxType,
        isAccepted,
        unreadCount,
        isUnread: unreadCount > 0,
      };
    }));

    res.status(200).json({
      success: true,
      data: formattedConversations,
    });
  } catch (error) {
    console.error('Get conversations error:', error);
    res.status(500).json({ message: 'Error fetching conversations', error: error.message });
  }
};

// Get Messages in Conversation
exports.getMessages = async (req, res) => {
  try {
    const userId = req.user.id;
    const { conversationId } = req.params;
    const { limit = 50, skip = 0 } = req.query;

    const conversation = await prisma.conversation.findUnique({ where: { conversationId: String(conversationId) } });
    const isUser1 = conversation?.participants?.user1Id === userId;
    const isUser2 = conversation?.participants?.user2Id === userId;
    if (!conversation || (!isUser1 && !isUser2)) {
      return res.status(404).json({ message: 'Conversation not found' });
    }
    const otherUser = isUser1
      ? {
          id: conversation.participants?.user2Id,
          name: conversation.participants?.user2Name,
          username: conversation.participants?.user2Username,
          profilePictureUrl: conversation.participants?.user2ProfilePictureUrl,
        }
      : {
          id: conversation.participants?.user1Id,
          name: conversation.participants?.user1Name,
          username: conversation.participants?.user1Username,
          profilePictureUrl: conversation.participants?.user1ProfilePictureUrl,
        };

    const messages = await prisma.message.findMany({
      where: { conversationId: String(conversationId) },
      orderBy: { createdAt: 'desc' },
      take: parseInt(limit, 10) || 50,
      skip: parseInt(skip, 10) || 0,
    });

    // Mark messages as read
    await prisma.message.updateMany(
      { where: { conversationId: String(conversationId), receiverId: userId, isRead: false },
        data: { isRead: true, readAt: new Date() } }
    );

    res.status(200).json({
      success: true,
      data: messages.reverse(),
      otherUser,
    });
  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({ message: 'Error fetching messages', error: error.message });
  }
};

// Get or create a direct conversation with a user (one per pair, enforced by unique conversationId)
exports.getOrCreateConversation = async (req, res) => {
  try {
    const userId = req.user.id;
    const targetUserId = String(req.params.userId || '').trim();
    if (!targetUserId || targetUserId === userId) {
      return res.status(400).json({ message: 'Invalid recipient.' });
    }
    const sender = await findUserById(userId);
    const receiver = await findUserById(targetUserId);
    if (!sender || !receiver) {
      return res.status(404).json({ message: 'User not found' });
    }
    const conversationId = generateConversationId(userId, targetUserId);
    let conversation = await prisma.conversation.findUnique({ where: { conversationId } });
    if (!conversation) {
      const senderFollowsReceiver = isFollowing(sender.followingIds || [], targetUserId);
      const inboxType = determineInboxType(sender.accountType, receiver.accountType, senderFollowsReceiver);
      conversation = await prisma.conversation.create({
        data: {
          conversationId,
          participants: {
            user1Id: userId,
            user1Name: sender.name,
            user1Username: sender.username,
            user1ProfilePictureUrl: sender.profilePictureUrl,
            user1AccountType: sender.accountType,
            user2Id: targetUserId,
            user2Name: receiver.name,
            user2Username: receiver.username,
            user2ProfilePictureUrl: receiver.profilePictureUrl,
            user2AccountType: receiver.accountType,
          },
          inboxTypes: { for_user1: 'messages', for_user2: inboxType },
          isAccepted: { by_user1: true, by_user2: inboxType === 'messages' || inboxType === 'connections' },
        },
      });
    }
    res.status(200).json({
      success: true,
      data: {
        conversationId,
        otherUser: {
          id: receiver.id,
          name: receiver.name,
          username: receiver.username,
          profilePictureUrl: receiver.profilePictureUrl,
        },
      },
    });
  } catch (error) {
    console.error('Get or create conversation error:', error);
    res.status(500).json({ message: 'Error opening conversation', error: error.message });
  }
};

// Accept Message Request
exports.acceptMessageRequest = async (req, res) => {
  try {
    const userId = req.user.id;
    const { conversationId } = req.params;

    const conversation = await prisma.conversation.findUnique({ where: { conversationId: String(conversationId) } });

    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isUser1 = conversation.participants?.user1Id === userId;

    const inboxTypes = { ...(conversation.inboxTypes || {}) };
    const isAccepted = { ...(conversation.isAccepted || {}) };
    if (isUser1) {
      isAccepted.by_user1 = true;
      inboxTypes.for_user1 = 'messages';
    } else {
      isAccepted.by_user2 = true;
      inboxTypes.for_user2 = 'messages';
    }

    // Update all messages in this conversation from requests to messages
    await prisma.message.updateMany(
      { where: { conversationId: String(conversationId), receiverId: userId, inbox: 'requests' },
        data: { inbox: 'messages', isAccepted: true } }
    );

    const updated = await updateConversation(conversation, { inboxTypes, isAccepted });

    res.status(200).json({
      success: true,
      message: 'Message request accepted',
      data: updated,
    });
  } catch (error) {
    console.error('Accept message request error:', error);
    res.status(500).json({ message: 'Error accepting message request', error: error.message });
  }
};

// Reject/Delete Conversation
exports.deleteConversation = async (req, res) => {
  try {
    const { conversationId } = req.params;

    const conversation = await prisma.conversation.findUnique({ where: { conversationId: String(conversationId) } });

    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    // Delete all messages in conversation
    await prisma.message.deleteMany({ where: { conversationId: String(conversationId) } });

    // Delete conversation
    await prisma.conversation.delete({ where: { id: conversation.id } });

    res.status(200).json({
      success: true,
      message: 'Conversation deleted',
    });
  } catch (error) {
    console.error('Delete conversation error:', error);
    res.status(500).json({ message: 'Error deleting conversation', error: error.message });
  }
};

// Get Unread Message Count
exports.getUnreadCount = async (req, res) => {
  try {
    const userId = req.user.id;

    const unreadCount = await prisma.message.count({
      where: {
        receiverId: userId,
        isRead: false,
      },
    });

    res.status(200).json({
      success: true,
      unreadCount,
    });
  } catch (error) {
    console.error('Get unread count error:', error);
    res.status(500).json({ message: 'Error fetching unread count', error: error.message });
  }
};

// Block User
exports.blockUser = async (req, res) => {
  try {
    const userId = req.user.id;
    const { targetUserId } = req.body;

    const conversationId = generateConversationId(userId, targetUserId);
    const conversation = await prisma.conversation.findUnique({ where: { conversationId } });

    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    await updateConversation(conversation, { blockedBy: String(userId) });

    res.status(200).json({
      success: true,
      message: 'User blocked',
    });
  } catch (error) {
    console.error('Block user error:', error);
    res.status(500).json({ message: 'Error blocking user', error: error.message });
  }
};

// Add Reaction to Message
exports.addReaction = async (req, res) => {
  try {
    const userId = req.user.id;
    const { messageId, emoji } = req.body;

    const message = await prisma.message.findUnique({ where: { id: String(messageId) } });
    if (!message) {
      return res.status(404).json({ message: 'Message not found' });
    }

    const reactions = Array.isArray(message.reactions) ? [...message.reactions] : [];
    const existingIndex = reactions.findIndex(
      (r) => r.userId === userId && r.emoji === emoji
    );

    if (existingIndex >= 0) {
      reactions.splice(existingIndex, 1);
    } else {
      reactions.push({ userId, emoji });
    }

    await prisma.message.update({ where: { id: message.id }, data: { reactions } });

    res.status(200).json({
      success: true,
      data: {
        messageId: message.id,
        reactions,
      },
    });
  } catch (error) {
    console.error('Add reaction error:', error);
    res.status(500).json({ message: 'Error adding reaction', error: error.message });
  }
};

// Mark Message as Read (Explicit)
exports.markMessageAsRead = async (req, res) => {
  try {
    const { messageId } = req.params;

    try {
      const message = await prisma.message.update({
        where: { id: String(messageId) },
        data: { isRead: true, readAt: new Date() },
      });
      return res.status(200).json({ success: true, data: message });
    } catch (error) {
      if (error.code === 'P2025') return res.status(404).json({ message: 'Message not found' });
      throw error;
    }
  } catch (error) {
    console.error('Mark as read error:', error);
    res.status(500).json({ message: 'Error marking message as read', error: error.message });
  }
};

// Set Typing Indicator
exports.setTypingIndicator = async (req, res) => {
  try {
    const userId = req.user.id;
    const { conversationId, isTyping } = req.body;

    const conversation = await prisma.conversation.findUnique({ where: { conversationId: String(conversationId) } });
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const typingIndicators = { ...(conversation.typingIndicators || {}) };
    const isUser1 = conversation.participants?.user1Id === userId;
    if (isUser1) {
      typingIndicators.user1Typing = isTyping;
    } else {
      typingIndicators.user2Typing = isTyping;
    }

    await updateConversation(conversation, { typingIndicators });

    res.status(200).json({
      success: true,
      data: {
        conversationId,
        typingIndicators,
      },
    });
  } catch (error) {
    console.error('Set typing indicator error:', error);
    res.status(500).json({ message: 'Error setting typing indicator', error: error.message });
  }
};

// Mute/Unmute Notifications
exports.toggleNotificationMute = async (req, res) => {
  try {
    const userId = req.user.id;
    const { conversationId } = req.params;

    const conversation = await prisma.conversation.findUnique({ where: { conversationId: String(conversationId) } });
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const muteNotifications = { ...(conversation.muteNotifications || {}) };
    const isUser1 = conversation.participants?.user1Id === userId;
    if (isUser1) {
      muteNotifications.by_user1 = !muteNotifications.by_user1;
    } else {
      muteNotifications.by_user2 = !muteNotifications.by_user2;
    }

    await updateConversation(conversation, { muteNotifications });

    res.status(200).json({
      success: true,
      muted: isUser1
        ? muteNotifications.by_user1
        : muteNotifications.by_user2,
    });
  } catch (error) {
    console.error('Toggle mute error:', error);
    res.status(500).json({ message: 'Error toggling notification mute', error: error.message });
  }
};
