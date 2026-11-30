process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sendMessage, getConversations } = require('../src/controllers/messageController');
const { createUser } = require('../src/services/userStore');
const prisma = require('../src/db/prisma');

const makeResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

test('sendMessage persists the requested receiver and lists the request', async () => {
  const suffix = `${Date.now()}-${Math.round(Math.random() * 9999)}`;
  const sender = {
    id: `msg-sender-${suffix}`,
    name: 'Sender', username: `sender_${suffix}`, email: `sender-${suffix}@example.com`,
    password: 'x', accountType: 'creator', followingIds: [],
  };
  const receiver = {
    id: `msg-receiver-${suffix}`,
    name: 'Receiver', username: `receiver_${suffix}`, email: `receiver-${suffix}@example.com`,
    password: 'x', accountType: 'creator', followingIds: [],
  };
  await createUser(sender);
  await createUser(receiver);

  let conversationId = '';
  try {
    const response = makeResponse();
    await sendMessage({
      body: { receiverId: receiver.id, text: 'Hello there.' },
      user: { id: sender.id },
    }, response);

    assert.equal(response.statusCode, 201);
    assert.equal(response.body.data.inbox, 'requests');
    conversationId = response.body.data.conversationId;

    const stored = await prisma.message.findFirst({ where: { receiverId: receiver.id } });
    assert.equal(stored.text, 'Hello there.');
    assert.equal(stored.conversationId, response.body.data.conversationId);

    const inbox = makeResponse();
    await getConversations({ user: { id: receiver.id }, query: { tab: 'requests' } }, inbox);
    assert.equal(inbox.statusCode, 200);
    const found = inbox.body.data.find((item) => item.conversationId === response.body.data.conversationId);
    assert.ok(found, 'receiver should see the message request');
    assert.equal(found.inboxType, 'requests');
  } finally {
    await prisma.message.deleteMany({ where: { OR: [{ senderId: sender.id }, { receiverId: receiver.id }] } });
    await prisma.conversation.deleteMany({ where: { conversationId } });
    await prisma.user.deleteMany({ where: { id: { in: [sender.id, receiver.id] } } });
  }
});
