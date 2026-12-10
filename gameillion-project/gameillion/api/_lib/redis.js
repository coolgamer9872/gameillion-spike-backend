'use strict';
const { Redis } = require('@upstash/redis');
const { env } = require('./config');
const { sha256 } = require('./crypto');

let client;
function getRedis() {
  if (globalThis.__GM_REDIS__) return globalThis.__GM_REDIS__; // test hook only
  if (!client) {
    const url = env('UPSTASH_REDIS_REST_URL') || env('KV_REST_API_URL');
    const token = env('UPSTASH_REDIS_REST_TOKEN') || env('KV_REST_API_TOKEN');
    if (!url || !token) throw new Error('Redis is not configured');
    client = new Redis({ url, token });
  }
  return client;
}

// Fixed-window counter. Returns true when the call is allowed.
async function allow(name, id, limit, windowSec) {
  const r = getRedis();
  const key = `rl:${name}:${sha256(id)}`; // ids (IPs, email hashes) are hashed: no raw IPs in the database
  const n = await r.incr(key);
  if (n === 1) await r.expire(key, windowSec);
  return n <= limit;
}

module.exports = { getRedis, allow };
