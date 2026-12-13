export function adminShopText(value: unknown, maxLength: number) {
  if (typeof value !== 'string' || /\p{Cc}/u.test(value)) return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
}

export function adminOwnerPasswordError(password: unknown) {
  if (typeof password !== 'string' || password.trim().length < 8) return 'Use at least 8 characters for the owner password.';
  if (new TextEncoder().encode(password).length > 72) return 'Use an owner password of at most 72 bytes.';
  return null;
}
