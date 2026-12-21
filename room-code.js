export const roomCodeSegment = '(?:[0-9a-f]{8}|[0-9a-f]{16})';
const roomCodePattern = new RegExp(`^${roomCodeSegment}$`);

export function isRoomCode(value) {
  return typeof value === 'string' && (value.length === 8 || value.length === 16) && roomCodePattern.test(value);
}
