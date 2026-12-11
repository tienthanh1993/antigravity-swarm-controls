'use strict';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const qualified = /^v1\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,63})?\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function chatId(value) {
  if (typeof value !== 'string' || value.length > 1024) return;
  let id;
  try { id = decodeURIComponent(value); } catch { return; }
  if (!id.includes('..') && (uuid.test(id) || qualified.test(id))) return id;
}

module.exports = { chatId };
