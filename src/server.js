// deploy: 2026-12-07
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const { createServer } = require('http');
const { Server } = require('socket.io');
const { verifyToken } = require('./utils/auth');
const { findById } = require('./services/userStore');
const { setRealtimeServer } = require('./services/realtime');
const connectDB = require('./config/db');
const prisma = require('./db/prisma');
const apiRoutes = require('./routes');
const { runContestWinnerJob } = require('./services/contestWinnerStore');

const app = express();

process.on('unhandledRejection', (error) => {
  console.error('Unhandled promise rejection:', error?.message || error);
});
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error?.message || error);
});

app.use('/uploads', express.static(require('path').join(__dirname, 'uploads')));
app.use(compression());
app.use(express.json());

// Short private cache for slow-changing read endpoints — cuts repeat-download
// bandwidth without serving stale writes (all are GET, user-scoped or public).
const READ_CACHE_PATTERNS = [
  /^\/rooms$/,
  /^\/rooms\/[^/]+\/(top|winner|winners)$/,
  /^\/claims\/config$/,
  /^\/ads$/,
];
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' && READ_CACHE_PATTERNS.some((pattern) => pattern.test(req.path))) {
    res.set('Cache-Control', 'private, max-age=30');
  }
  return next();
});

const normalizeOrigins = (value) => {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
};


const getAllowedOrigins = () => {
  const configuredOrigins = [
    ...normalizeOrigins(process.env.CORS_ORIGIN),
    ...normalizeOrigins(process.env.FRONTEND_URL),
  ].map((origin) => origin.replace(/\/+$/, ''));
  const defaultOrigins = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ];

  return Array.from(new Set([...defaultOrigins, ...configuredOrigins]));
};

const isAllowedOrigin = (origin) => {
  if (!origin) return true;
  const allowed = new Set(getAllowedOrigins());
  return allowed.has(origin);
};

app.use(cors({
  origin(origin, callback) {
    if (!origin || isAllowedOrigin(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`Origin ${origin} is not allowed by CORS.`));
  },
  credentials: true,
}));

const DEFAULT_PORT = 5000;
const PORT = Number(process.env.PORT) || DEFAULT_PORT;

app.get('/', (req, res) => {
  res.send('Ochilive backend is running');
});

app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use('/api', apiRoutes);

app.use('/api', (error, req, res, next) => {
  if (res.headersSent) return next(error);
  console.error(`API ${req.method} ${req.originalUrl} failed:`, error);
  const status = Number(error.status) >= 400 && Number(error.status) < 600 ? Number(error.status) : 500;
  const expose = status < 500 && typeof error.message === 'string' && error.message;
  return res.status(status).json({ message: expose || 'Something went wrong on our side. Please try again.' });
});

const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin(origin, callback) {
      if (!origin || isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} is not allowed by Socket.IO CORS.`));
    },
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

setRealtimeServer(io);

io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    const payload = token ? verifyToken(token) : null;
    if (!payload) return next(new Error('Authentication required.'));
    const user = await findById(payload.sub);
    if (!user) return next(new Error('Account not found.'));
    socket.userId = user.id;
    return next();
  } catch (error) {
    return next(new Error('Invalid session.'));
  }
});

io.on('connection', (socket) => {
  console.log('Socket connected:', socket.id, 'User:', socket.userId);
  socket.join(`user:${socket.userId}`);

  socket.emit('dashboard:update', {
    totals: {
      liveRooms: 18,
      viewers: 12400,
      walletBalance: 12480,
    },
  });

  // ===== MESSAGING EVENTS =====

  // Join conversation room
  socket.on('message:join-conversation', (data) => {
    const { conversationId } = data;
    socket.join(`conversation:${conversationId}`);
    socket.emit('message:joined-conversation', { conversationId });
  });

  // Leave conversation room
  socket.on('message:leave-conversation', (data) => {
    const { conversationId } = data;
    socket.leave(`conversation:${conversationId}`);
  });

  // Send real-time message to conversation
  socket.on('message:new-message', (data) => {
    const { conversationId, message } = data;
    io.to(`conversation:${conversationId}`).emit('message:received', {
      conversationId,
      message,
    });
  });

  // Typing indicator
  socket.on('message:typing', (data) => {
    const { conversationId, userId, isTyping } = data;
    io.to(`conversation:${conversationId}`).emit('message:user-typing', {
      conversationId,
      userId,
      isTyping,
    });
  });

  // Message reaction
  socket.on('message:reaction', (data) => {
    const { conversationId, messageId, emoji, userId } = data;
    io.to(`conversation:${conversationId}`).emit('message:reaction-added', {
      conversationId,
      messageId,
      emoji,
      userId,
    });
  });

  // Read receipt
  socket.on('message:read', (data) => {
    const { conversationId, messageId, userId } = data;
    io.to(`conversation:${conversationId}`).emit('message:marked-read', {
      conversationId,
      messageId,
      userId,
      readAt: new Date(),
    });
  });

  // Mark conversation as read
  socket.on('message:conversation-read', (data) => {
    const { conversationId, userId } = data;
    io.to(`user:${userId}`).emit('message:conversation-cleared', {
      conversationId,
    }); 
  });

  socket.on('disconnect', () => {
    console.log('Socket disconnected:', socket.id);
  });
});

const DB_KEEPALIVE_MS = 4 * 60 * 1000;

const startDbKeepAlive = () => {
  if (!process.env.DATABASE_URL) return;
  const timer = setInterval(() => {
    prisma.$queryRaw`SELECT 1`.catch((error) => {
      console.warn('DB keep-alive ping failed:', error.message);
    });
  }, DB_KEEPALIVE_MS);
  if (typeof timer.unref === 'function') timer.unref();
};

const CONTEST_WINNER_JOB_MS = 60 * 60 * 1000;

// Backup scheduler: the Render cron service is the primary trigger, but this
// hourly in-process run (plus one catch-up run at boot) keeps winners frozen
// even if the cron job is not configured. The job is idempotent.
const runContestWinnerJobSafely = () => {
  runContestWinnerJob()
    .then((results) => console.log('Contest winner job:', JSON.stringify(results)))
    .catch((error) => console.warn('Contest winner job failed:', error?.message || error));
};

const startContestWinnerJob = () => {
  const timer = setInterval(runContestWinnerJobSafely, CONTEST_WINNER_JOB_MS);
  if (typeof timer.unref === 'function') timer.unref();
  setTimeout(runContestWinnerJobSafely, 30000).unref?.();
};

const startServer = (port) => {
  server.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on port ${port}`);
  }).on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Another Ochi Live backend instance is running. Stop the stale server before starting a new one.`);
      process.exit(1);
    }

    console.error(err);
    process.exit(1);
  });
};

if (require.main === module && process.env.NODE_ENV !== 'test') {
  connectDB().then((connected) => {
    if (process.env.DATABASE_URL && !connected) {
      console.error('Server startup aborted because the configured PostgreSQL database is unavailable.');
      process.exit(1);
    }
    startDbKeepAlive();
    startContestWinnerJob();
    startServer(PORT);
  });
}

module.exports = { app, server, io };
