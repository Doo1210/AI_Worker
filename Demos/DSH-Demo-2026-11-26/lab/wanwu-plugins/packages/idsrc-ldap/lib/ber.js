// 最小 LDAPv3 消息编解码（RFC 4511 的 BER 子集）：BindRequest/Response、SearchRequest/ResultEntry/ResultDone、UnbindRequest。
// 插件不能引入外部 npm 依赖（平台仓库不代理公共源），因此自带；只覆盖身份同步与登录校验所需的操作。

// ---------- TLV ----------
function length(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
export const tlv = (tag, content) => Buffer.concat([Buffer.from([tag]), length(content.length), content]);
export const seq = (...items) => tlv(0x30, Buffer.concat(items));
export const set = (...items) => tlv(0x31, Buffer.concat(items));
export const str = (value, tag = 0x04) => tlv(tag, Buffer.from(String(value), 'utf8'));
export const bool = value => tlv(0x01, Buffer.from([value ? 0xff : 0]));
export function int(value, tag = 0x02) {
  const bytes = [];
  let v = value;
  do { bytes.unshift(v & 0xff); v >>= 8; } while (v > 0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(tag, Buffer.from(bytes));
}

// 读一个 TLV：返回 { tag, content, end }；数据不完整时返回 null
export function read(buffer, offset = 0) {
  if (buffer.length < offset + 2) return null;
  const tag = buffer[offset];
  let len = buffer[offset + 1], pos = offset + 2;
  if (len & 0x80) {
    const count = len & 0x7f;
    if (buffer.length < pos + count) return null;
    len = 0;
    for (let i = 0; i < count; i++) len = len * 256 + buffer[pos + i];
    pos += count;
  }
  if (buffer.length < pos + len) return null;
  return { tag, content: buffer.subarray(pos, pos + len), end: pos + len };
}
export function children(content) {
  const items = [];
  for (let offset = 0; offset < content.length;) { const item = read(content, offset); items.push(item); offset = item.end; }
  return items;
}
export const toInt = content => content.reduce((n, b) => n * 256 + b, 0);
export const toStr = content => Buffer.from(content).toString('utf8');

// ---------- 过滤器 ----------
// 支持 (&...)、(|...)、(!...)、(attr=value)、(attr=*)；值中的 \XX 转义按 RFC 4515 解码
export function parseFilter(text) {
  let pos = 0;
  const expect = ch => { if (text[pos] !== ch) throw new Error(`LDAP 过滤器语法错误：位置 ${pos} 处应为 ${ch}：${text}`); pos++; };
  function node() {
    expect('(');
    let result;
    if (text[pos] === '&' || text[pos] === '|') {
      const op = text[pos++], items = [];
      while (text[pos] === '(') items.push(node());
      result = { op, items };
    } else if (text[pos] === '!') { pos++; result = { op: '!', item: node() }; }
    else {
      const close = text.indexOf(')', pos);
      const [attr, ...rest] = text.slice(pos, close).split('=');
      const value = rest.join('=').replace(/\\([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      result = value === '*' ? { op: 'present', attr } : { op: 'eq', attr, value };
      pos = close;
    }
    expect(')');
    return result;
  }
  const result = node();
  if (pos !== text.length) throw new Error(`LDAP 过滤器有多余内容：${text}`);
  return result;
}
export function encodeFilter(f) {
  if (f.op === '&') return tlv(0xa0, Buffer.concat(f.items.map(encodeFilter)));
  if (f.op === '|') return tlv(0xa1, Buffer.concat(f.items.map(encodeFilter)));
  if (f.op === '!') return tlv(0xa2, encodeFilter(f.item));
  if (f.op === 'present') return str(f.attr, 0x87);
  return tlv(0xa3, Buffer.concat([str(f.attr), str(f.value)]));
}
export function decodeFilter({ tag, content }) {
  if (tag === 0xa0 || tag === 0xa1) return { op: tag === 0xa0 ? '&' : '|', items: children(content).map(decodeFilter) };
  if (tag === 0xa2) return { op: '!', item: decodeFilter(read(content)) };
  if (tag === 0x87) return { op: 'present', attr: toStr(content) };
  const [attr, value] = children(content);
  return { op: 'eq', attr: toStr(attr.content), value: toStr(value.content) };
}
export const escapeValue = value => String(value).replace(/[\\*()\0]/g, ch => `\\${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);

// ---------- 消息 ----------
export const OP = { bind: 0x60, bindResponse: 0x61, unbind: 0x42, search: 0x63, entry: 0x64, done: 0x65 };
export const message = (id, op) => seq(int(id), op);
export const bindRequest = (dn, password) => tlv(OP.bind, Buffer.concat([int(3), str(dn), str(password, 0x80)]));
export const unbindRequest = () => Buffer.from([OP.unbind, 0]);
export const SCOPE = { base: 0, one: 1, sub: 2 };
export const searchRequest = ({ base, scope = 'sub', filter = '(objectClass=*)', attributes = [], sizeLimit = 0 }) =>
  tlv(OP.search, Buffer.concat([str(base), int(SCOPE[scope], 0x0a), int(0, 0x0a), int(sizeLimit), int(0), bool(false),
    encodeFilter(typeof filter === 'string' ? parseFilter(filter) : filter), seq(...attributes.map(name => str(name)))]));
export const result = (op, code, diagnostic = '') => tlv(op, Buffer.concat([int(code, 0x0a), str(''), str(diagnostic)]));
// 属性值按原始字节保留（AD 的 objectGUID 等二进制属性），读取方自行决定按文本还是二进制解释
export const searchEntry = (dn, attributes) => tlv(OP.entry, Buffer.concat([str(dn),
  seq(...Object.entries(attributes).map(([name, values]) => seq(str(name), set(...[].concat(values).map(v => tlv(0x04, Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8')))))))]));

export function decodeMessage(item) {
  const [id, op] = children(item.content);
  const messageId = toInt(id.content);
  const parts = op.tag === OP.unbind ? [] : children(op.content);
  switch (op.tag) {
    case OP.bind: return { messageId, type: 'bind', dn: toStr(parts[1].content), password: toStr(parts[2].content) };
    case OP.unbind: return { messageId, type: 'unbind' };
    case OP.search: return { messageId, type: 'search', base: toStr(parts[0].content), scope: toInt(parts[1].content), sizeLimit: toInt(parts[3].content),
      filter: decodeFilter(parts[6]), attributes: children(parts[7].content).map(a => toStr(a.content)) };
    case OP.entry: return { messageId, type: 'entry', dn: toStr(parts[0].content),
      attributes: Object.fromEntries(children(parts[1].content).map(attr => { const [name, values] = children(attr.content); return [toStr(name.content), children(values.content).map(v => Buffer.from(v.content))]; })) };
    case OP.bindResponse: case OP.done: return { messageId, type: op.tag === OP.done ? 'done' : 'bindResponse', code: toInt(parts[0].content), diagnostic: toStr(parts[2].content) };
    default: return { messageId, type: 'unknown', tag: op.tag };
  }
}

// 从流中切出完整的 LDAPMessage
export function* split(state) {
  for (;;) {
    const item = read(state.buffer);
    if (!item) return;
    state.buffer = state.buffer.subarray(item.end);
    yield item;
  }
}
