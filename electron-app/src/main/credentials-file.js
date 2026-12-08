/**
 * credentials-file.js — The owner's Shop ID and password as a small text file, saved to
 * Downloads once they are created (after paying for a plan) so the owner can sign in again.
 */

const path = require('path');
const fs = require('fs');

const SUPPORT_WHATSAPP = '+91 88285 92108';

function credentialsText({ shopName, shopId, password }, now = new Date()) {
  return [
    'ScanItPrintIt shop login',
    '========================',
    '',
    `Shop name : ${shopName || ''}`,
    `Shop ID   : ${shopId}`,
    `Password  : ${password}`,
    '',
    'Windows app: choose "Log in" and enter this Shop ID and password.',
    'Website    : https://www.scanitprintit.in/login (same Shop ID and password).',
    'Renewing or changing your plan keeps this Shop ID and password.',
    '',
    'Keep this file private. Anyone with these details can open your shop.',
    `Help on WhatsApp: ${SUPPORT_WHATSAPP}`,
    `Saved: ${now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`,
    '',
  ].join('\r\n');
}

function credentialsFileName(shopId) {
  const safe = String(shopId).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'shop';
  return `ScanItPrintIt-login-${safe}.txt`;
}

// Writes into `dir` without overwriting: "name.txt", then "name (1).txt", "name (2).txt", …
async function saveCredentialsFile(dir, info, fsApi = fs.promises) {
  const name = credentialsFileName(info.shopId);
  const ext = path.extname(name);
  const stem = name.slice(0, -ext.length);
  const text = credentialsText(info);
  for (let n = 0; n < 100; n++) {
    const filePath = path.join(dir, n ? `${stem} (${n})${ext}` : name);
    try {
      await fsApi.writeFile(filePath, text, { encoding: 'utf8', flag: 'wx' });
      return filePath;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Too many saved copies of this login.');
}

module.exports = { credentialsText, credentialsFileName, saveCredentialsFile };
