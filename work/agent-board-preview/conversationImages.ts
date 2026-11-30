export const MAX_IMAGES = 3;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const IMAGE_DATA_URL_LIMIT = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 40;
const imagePrefix = /^data:image\/(png|jpeg|gif|webp);base64,/i;

export function imageDataUrl(value: unknown) {
  return typeof value === 'string' && value.length <= IMAGE_DATA_URL_LIMIT && imagePrefix.test(value)
    && /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(value.indexOf(',') + 1)) ? value : null;
}

export function decodeImage(url: string) {
  const prefix = imagePrefix.exec(url);
  if (!prefix) return;
  const format = prefix[1].toLowerCase();
  const body = Buffer.from(url.slice(prefix[0].length), 'base64');
  const valid = format === 'png' ? body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    : format === 'jpeg' ? body.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
      : format === 'gif' ? /^GIF8[79]a$/.test(body.toString('ascii', 0, 6))
        : body.toString('ascii', 0, 4) === 'RIFF' && body.toString('ascii', 8, 12) === 'WEBP';
  if (valid && body.length <= MAX_IMAGE_BYTES) return { body, type: 'image/' + format };
}
