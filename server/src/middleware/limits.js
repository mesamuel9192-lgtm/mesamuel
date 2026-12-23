import { rateLimit } from 'express-rate-limit';
import { config } from '../config.js';

// In-memory counters: fine for one server. With several servers, use a shared store (e.g. rate-limit-redis).
const make = (windowMs, limit, message) => rateLimit({
  windowMs, limit, standardHeaders: 'draft-8', legacyHeaders: false,
  skip: () => config.isTest,
  message: { error: message },
});

export const apiLimiter = make(60_000, 300, 'Too many requests. Please wait a minute and try again.');
export const authLimiter = make(15 * 60_000, 20, 'Too many attempts. Please wait 15 minutes and try again.');
export const codeLimiter = make(60 * 60_000, 6, 'Too many codes requested. Please wait an hour and try again.');
export const messageLimiter = make(60_000, 30, "You're sending messages too quickly. Please slow down.");
