export type AttributeMap = Record<string, string>;

/**
 * 解析 HLS 属性列表，例如：
 *   BANDWIDTH=1280000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
 * 支持引号内的逗号与等号，属性名统一转为大写。
 */
export function parseAttributeList(input: string): AttributeMap {
  const result: AttributeMap = {};
  let i = 0;
  while (i < input.length) {
    while (i < input.length && (input[i] === ',' || input[i] === ' ' || input[i] === '\t')) i++;
    if (i >= input.length) break;

    const nameStart = i;
    while (i < input.length && input[i] !== '=' && input[i] !== ',') i++;
    const name = input.slice(nameStart, i).trim().toUpperCase();
    if (input[i] !== '=') {
      if (input[i] === ',') i++;
      continue;
    }
    i++; // 跳过 '='

    let value: string;
    if (input[i] === '"') {
      i++;
      const start = i;
      while (i < input.length && input[i] !== '"') i++;
      value = input.slice(start, i);
      if (input[i] === '"') i++;
      while (i < input.length && input[i] !== ',') i++;
    } else {
      const start = i;
      while (i < input.length && input[i] !== ',') i++;
      value = input.slice(start, i).trim();
    }
    if (name) result[name] = value;
  }
  return result;
}
