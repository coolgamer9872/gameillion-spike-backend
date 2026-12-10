'use strict';
const { env } = require('./config');

// Sends the one-time restore code through Resend's REST API (no extra dependency).
async function sendRestoreCode(to, code) {
  const key = env('RESEND_API_KEY'), from = env('EMAIL_FROM');
  if (globalThis.__GM_MAIL__) return globalThis.__GM_MAIL__(to, code); // test hook only
  if (!key || !from) throw new Error('Email is not configured');
  const text =
    `Your Gameillion code is ${code}\n\n` +
    `Enter it in Gameillion to restore your Unlimited access. It expires in 10 minutes and works once.\n\n` +
    `If you didn't ask for this, you can ignore this email — nobody can get in without the code.`;
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:420px">` +
    `<p>Your Gameillion code is</p>` +
    `<p style="font-size:32px;letter-spacing:6px;font-weight:bold;margin:8px 0">${code}</p>` +
    `<p>Enter it in Gameillion to restore your Unlimited access. It expires in 10 minutes and works once.</p>` +
    `<p style="color:#666">If you didn't ask for this, you can ignore this email — nobody can get in without the code.</p></div>`;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject: `Your Gameillion code: ${code}`, text, html }),
  });
  if (!r.ok) throw new Error('Resend rejected the message (' + r.status + ')');
}

module.exports = { sendRestoreCode };
