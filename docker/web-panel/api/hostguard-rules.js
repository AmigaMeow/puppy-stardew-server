/**
 * HostGuard rules.json validator (panel side).
 *
 * Accepts and rejects exactly what HostGuard.Core accepts and rejects
 * (src/HostGuard.Core/RuleTable.cs, RuleTable.Parse), so a file the panel saves is never thrown
 * away by HostGuard as a whole:
 *   - JSON with // and block comments and trailing commas (System.Text.Json with
 *     CommentHandling.Skip and AllowTrailingCommas), nesting depth at most 64; a UTF-8 BOM is
 *     dropped (HostGuard reads the file with File.ReadAllText, which drops it too).
 *   - Top level: object with "version" (integer literal, 1..2147483647), "rules" (array) and
 *     optionally "note" (any value). Any other top-level key is an error.
 *   - Rule: object with "match" and "action" (required), "id" (non-blank string; when missing
 *     HostGuard names it "rule-<index>"), "note" (string), "enabled" (true/false). Other keys are
 *     errors. Ids must be unique (default names included).
 *   - match: at least one of state menuType eventId festivalId location minigame (non-empty
 *     strings; state must be a HostGuard state name) and dialogueUp (true/false).
 *   - action.type one of the 11 action types, with exactly the parameters that type uses:
 *     press_key key (Escape Enter Space Y N, exact case); choose index (integer 0..20) or
 *     textContains (non-blank string), not both; warp location (required) + tile; park optional
 *     location + tile; tile = [x, y], integers 0..10000; wait seconds (integer 1..3600);
 *     notify message (non-blank, at most 200 characters).
 *   - Integers must be written as integers ("5", not "5.0" or "5e0"), like JsonElement.TryGetInt32.
 *   - When a key appears twice in one object HostGuard uses the last one for lookups but checks
 *     every one for unknown names; the same is done here.
 *
 * Panel-only checks: MAX_BYTES / MAX_RULES guard the panel itself (HostGuard has no such limits).
 * Warnings never make a file invalid (states that never match, missing id).
 *
 * Must stay Node 12 compatible: no ?., ??, replaceAll, etc.
 * Messages are Simplified Chinese because they are shown to the server owner as-is.
 */

const MAX_BYTES = 256 * 1024;
const MAX_RULES = 500;
const MAX_ERRORS = 100;
const MAX_DEPTH = 64; // System.Text.Json JsonDocumentOptions.MaxDepth default

const STATES = [
  'BOOT', 'TITLE', 'LOADING', 'IDLE_PAUSED', 'ACTIVE', 'WAIT_SLEEP', 'DAY_TRANSITION',
  'IN_MENU', 'IN_EVENT', 'IN_FESTIVAL', 'IN_MINIGAME', 'STUCK', 'RECOVERING', 'SAFE_MODE',
];
// HostGuard compares match.state with the base state, so these never match (contract).
const NEVER_MATCH_STATES = ['STUCK', 'RECOVERING', 'SAFE_MODE'];

const MATCH_KEYS = ['state', 'menuType', 'eventId', 'festivalId', 'location', 'minigame', 'dialogueUp'];

const ACTION_TYPES = [
  'confirm_menu', 'close_menu', 'press_key', 'skip_event', 'advance_dialogue',
  'choose', 'warp', 'park', 'wait', 'escalate', 'notify',
];

const PRESS_KEYS = ['Escape', 'Enter', 'Space', 'Y', 'N'];

// Parameters each action type may carry (besides "type").
const ACTION_PARAMS = {
  confirm_menu: [],
  close_menu: [],
  press_key: ['key'],
  skip_event: [],
  advance_dialogue: [],
  choose: ['index', 'textContains'],
  warp: ['location', 'tile'],
  park: ['location', 'tile'],
  wait: ['seconds'],
  escalate: [],
  notify: ['message'],
};

const TOP_KEYS = ['version', 'rules', 'note'];
const RULE_KEYS = ['id', 'match', 'action', 'note', 'enabled'];

const LIMITS = {
  chooseIndexMax: 20,
  tileMax: 10000,
  waitSecondsMin: 1,
  waitSecondsMax: 3600,
  notifyMessageMax: 200,
};

// Characters .NET's char.IsWhiteSpace treats as white space (string.IsNullOrWhiteSpace).
const DOTNET_BLANK_RE = /^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]*$/;

function isBlank(s) {
  return DOTNET_BLANK_RE.test(s);
}

// ---------------------------------------------------------------------------------------------
// JSON parser with the same leniency as HostGuard (comments, trailing commas). Produces nodes:
//   {k:'object', props:[{name, value}]}, {k:'array', items:[...]}, {k:'string', v},
//   {k:'number', v, raw}, {k:'bool', v}, {k:'null'}
// so that duplicate keys and the literal text of numbers are kept.

function JsonSyntaxError(message, pos) {
  this.message = message;
  this.pos = pos;
}

function parseJsonNodes(text) {
  let i = 0;
  const n = text.length;

  function fail(msg, at) { throw new JsonSyntaxError(msg, at === undefined ? i : at); }

  function skipWs() {
    for (;;) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D) { i++; continue; }
      if (c === 0x2F) { // '/'
        const d = text.charCodeAt(i + 1);
        if (d === 0x2F) {
          i += 2;
          while (i < n && text.charCodeAt(i) !== 0x0A && text.charCodeAt(i) !== 0x0D) {
            // System.Text.Json refuses these two separators inside a // comment.
            if (text.charCodeAt(i) === 0x2028 || text.charCodeAt(i) === 0x2029) fail('// 注释里有不允许的行分隔符（U+2028/U+2029）');
            i++;
          }
          continue;
        }
        if (d === 0x2A) {
          const end = text.indexOf('*/', i + 2);
          if (end === -1) fail('注释没有结束（少了 */）');
          i = end + 2;
          continue;
        }
        fail('这里不能有 /');
      }
      return;
    }
  }

  function parseString() {
    const start = i;
    i++; // opening quote
    let out = '';
    let chunk = i;
    for (;;) {
      if (i >= n) fail('字符串没有结束（少了引号）', start);
      const c = text.charCodeAt(i);
      if (c === 0x22) { out += text.slice(chunk, i); i++; break; }
      if (c < 0x20) fail('字符串里不能直接换行或有控制字符');
      if (c === 0x5C) {
        out += text.slice(chunk, i);
        const e = text.charAt(i + 1);
        if (e === 'u') {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('\\u 后面要有 4 个十六进制数字');
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          const map = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
          if (!Object.prototype.hasOwnProperty.call(map, e)) fail('字符串里有不合法的转义 \\' + e);
          out += map[e];
          i += 2;
        }
        chunk = i;
        continue;
      }
      i++;
    }
    // Lone surrogates cannot be read as text by HostGuard either.
    for (let k = 0; k < out.length; k++) {
      const c = out.charCodeAt(k);
      if (c >= 0xD800 && c <= 0xDBFF) {
        const d = out.charCodeAt(k + 1);
        if (!(d >= 0xDC00 && d <= 0xDFFF)) fail('字符串里有不成对的 \\u 代理字符', start);
        k++;
      } else if (c >= 0xDC00 && c <= 0xDFFF) {
        fail('字符串里有不成对的 \\u 代理字符', start);
      }
    }
    return { k: 'string', v: out };
  }

  function parseNumber() {
    const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i, i + 400));
    if (!m) fail('数字格式不对');
    i += m[0].length;
    return { k: 'number', v: Number(m[0]), raw: m[0] };
  }

  function parseValue(depth) {
    skipWs();
    if (i >= n) fail('文件在结尾处不完整（可能少了括号或引号）');
    const c = text.charAt(i);
    if (c === '{' || c === '[') {
      if (depth + 1 > MAX_DEPTH) fail('嵌套太深（最多 ' + MAX_DEPTH + ' 层）');
      return c === '{' ? parseObject(depth + 1) : parseArray(depth + 1);
    }
    if (c === '"') return parseString();
    if (c === '-' || (c >= '0' && c <= '9')) return parseNumber();
    if (text.startsWith('true', i)) { i += 4; return { k: 'bool', v: true }; }
    if (text.startsWith('false', i)) { i += 5; return { k: 'bool', v: false }; }
    if (text.startsWith('null', i)) { i += 4; return { k: 'null' }; }
    fail('这里应该是一个值（字符串、数字、对象、数组、true、false 或 null）');
    return null;
  }

  function parseObject(depth) {
    i++; // {
    const props = [];
    skipWs();
    if (text.charAt(i) === '}') { i++; return { k: 'object', props: props }; }
    for (;;) {
      skipWs();
      if (text.charAt(i) !== '"') {
        if (i >= n) fail('文件在结尾处不完整（可能少了括号或引号）');
        fail('这里应该是用双引号括起来的字段名');
      }
      const name = parseString().v;
      skipWs();
      if (text.charAt(i) !== ':') fail('字段名后面少了冒号');
      i++;
      const value = parseValue(depth);
      props.push({ name: name, value: value });
      skipWs();
      const c = text.charAt(i);
      if (c === ',') {
        i++;
        skipWs();
        if (text.charAt(i) === '}') { i++; return { k: 'object', props: props }; } // trailing comma
        continue;
      }
      if (c === '}') { i++; return { k: 'object', props: props }; }
      if (i >= n) fail('文件在结尾处不完整（可能少了括号或引号）');
      fail('这里少了逗号或 }');
    }
  }

  function parseArray(depth) {
    i++; // [
    const items = [];
    skipWs();
    if (text.charAt(i) === ']') { i++; return { k: 'array', items: items }; }
    for (;;) {
      items.push(parseValue(depth));
      skipWs();
      const c = text.charAt(i);
      if (c === ',') {
        i++;
        skipWs();
        if (text.charAt(i) === ']') { i++; return { k: 'array', items: items }; } // trailing comma
        continue;
      }
      if (c === ']') { i++; return { k: 'array', items: items }; }
      if (i >= n) fail('文件在结尾处不完整（可能少了括号或引号）');
      fail('这里少了逗号或 ]');
    }
  }

  const root = parseValue(0);
  skipWs();
  if (i < n) fail('值的后面还有多余的内容');
  return root;
}

// Plain JS value of a node (duplicate keys: the last one wins, like JSON.parse).
function toPlain(node) {
  switch (node.k) {
    case 'object': {
      const o = {};
      node.props.forEach(function(p) {
        Object.defineProperty(o, p.name, { value: toPlain(p.value), enumerable: true, writable: true, configurable: true });
      });
      return o;
    }
    case 'array': return node.items.map(toPlain);
    case 'null': return null;
    default: return node.v;
  }
}

// Last property with this name (System.Text.Json TryGetProperty), or null.
function getProp(obj, name) {
  let found = null;
  for (let i = 0; i < obj.props.length; i++) {
    if (obj.props[i].name === name) found = obj.props[i].value;
  }
  return found;
}

// JsonElement.TryGetInt32: an integer literal (no fraction / exponent) inside the int32 range.
function int32Of(node) {
  if (!node || node.k !== 'number' || !/^-?(?:0|[1-9][0-9]*)$/.test(node.raw)) return null;
  const v = Number(node.raw);
  if (v < -2147483648 || v > 2147483647) return null;
  return v;
}

function describeNode(node) {
  if (!node) return '没有';
  switch (node.k) {
    case 'null': return 'null';
    case 'array': return '数组';
    case 'string': return '字符串';
    case 'number': return '数字 ' + node.raw;
    case 'bool': return '布尔值';
    case 'object': return '对象';
    default: return node.k;
  }
}

function lineCol(text, pos) {
  const before = text.slice(0, pos);
  const lines = before.split('\n');
  return '第 ' + lines.length + ' 行第 ' + (lines[lines.length - 1].length + 1) + ' 列附近';
}

/**
 * Validate rules.json text.
 * @param {string} text
 * @returns {{valid:boolean, errors:Array<{path:string,message:string}>, warnings:Array<{path:string,message:string}>, parsed:object|null, ruleCount:number, version:number|null, bytes:number}}
 */
function validateRulesText(text) {
  const errors = [];
  const warnings = [];
  let truncated = false;

  function addError(path, message) {
    if (errors.length >= MAX_ERRORS) {
      truncated = true;
      return;
    }
    errors.push({ path: path, message: message });
  }

  function addWarning(path, message) {
    if (warnings.length >= MAX_ERRORS) return;
    warnings.push({ path: path, message: message });
  }

  function result(parsed, ruleCount, version, bytes) {
    if (truncated) {
      errors.push({ path: '', message: '错误太多，只显示前 ' + MAX_ERRORS + ' 条' });
    }
    return {
      valid: errors.length === 0,
      errors: errors,
      warnings: warnings,
      parsed: parsed,
      ruleCount: ruleCount,
      version: version,
      bytes: bytes,
    };
  }

  if (typeof text !== 'string') {
    addError('', '规则内容必须是文本');
    return result(null, 0, null, 0);
  }

  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_BYTES) {
    addError('', '文件太大：' + Math.ceil(bytes / 1024) + ' KB，面板最多接受 ' + (MAX_BYTES / 1024) + ' KB');
    return result(null, 0, null, bytes);
  }

  if (!text.trim()) {
    addError('', '规则内容是空的');
    return result(null, 0, null, bytes);
  }

  // Strip a UTF-8 BOM, which editors on Windows like to add (HostGuard drops it when reading).
  const body = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;

  let root;
  try {
    root = parseJsonNodes(body);
  } catch (err) {
    if (!(err instanceof JsonSyntaxError)) throw err;
    addError('', '不是合法的 JSON：' + lineCol(body, err.pos) + '，' + err.message +
      '（常见原因：多了或少了逗号、引号不配对、括号不配对）');
    return result(null, 0, null, bytes);
  }

  if (root.k !== 'object') {
    addError('', '最外层必须是一个对象，形如 {"version": 1, "rules": [...]}');
    return result(null, 0, null, bytes);
  }
  const parsed = toPlain(root);

  let version = null;
  const verNode = getProp(root, 'version');
  if (!verNode) {
    addError('version', '缺少 version（版本号，正整数）');
  } else {
    const v = int32Of(verNode);
    if (v === null || v < 1) {
      addError('version', 'version 必须是正整数（1、2、3……），现在是' + describeNode(verNode));
    } else {
      version = v;
    }
  }

  root.props.forEach(function(p) {
    if (TOP_KEYS.indexOf(p.name) === -1) {
      addError(p.name, '不认识的顶层字段 "' + p.name + '"，最外层只能有 version、rules、note（HostGuard 会因此拒绝整个文件）');
    }
  });

  const rulesNode = getProp(root, 'rules');
  if (!rulesNode) {
    addError('rules', '缺少 rules（规则数组）');
    return result(parsed, 0, version, bytes);
  }
  if (rulesNode.k !== 'array') {
    addError('rules', 'rules 必须是数组，现在是' + describeNode(rulesNode));
    return result(parsed, 0, version, bytes);
  }

  const list = rulesNode.items;
  if (list.length > MAX_RULES) {
    addError('rules', '规则太多：' + list.length + ' 条，面板最多接受 ' + MAX_RULES + ' 条');
    return result(parsed, list.length, version, bytes);
  }

  const seenIds = {};
  list.forEach(function(ruleNode, index) {
    const base = 'rules[' + index + ']';
    const before = errors.length;
    if (ruleNode.k !== 'object') {
      addError(base, '每条规则必须是对象，现在是' + describeNode(ruleNode));
      return;
    }
    let id = 'rule-' + index;
    let hasId = false;
    ruleNode.props.forEach(function(p) {
      const v = p.value;
      switch (p.name) {
        case 'id':
          hasId = true;
          if (v.k !== 'string' || isBlank(v.v)) addError(base + '.id', 'id 必须是非空字符串');
          else id = v.v;
          break;
        case 'note':
          if (v.k !== 'string') addError(base + '.note', 'note 必须是字符串');
          break;
        case 'enabled':
          if (v.k !== 'bool') addError(base + '.enabled', 'enabled 必须是 true 或 false');
          break;
        case 'match':
        case 'action':
          break;
        default:
          addError(base + '.' + p.name, '规则里不认识的字段 "' + p.name + '"，只能有 ' + RULE_KEYS.join('、'));
      }
    });

    const matchNode = getProp(ruleNode, 'match');
    if (!matchNode) addError(base + '.match', '缺少 match（匹配条件）');
    else checkMatch(matchNode, base + '.match');

    const actionNode = getProp(ruleNode, 'action');
    if (!actionNode) addError(base + '.action', '缺少 action（要做的动作）');
    else checkAction(actionNode, base + '.action');

    // Like HostGuard: ids are compared only for rules without other errors.
    if (errors.length === before && !truncated) {
      if (Object.prototype.hasOwnProperty.call(seenIds, id)) {
        addError(base + '.id', 'id "' + id + '" 和第 ' + (seenIds[id] + 1) + ' 条规则重复' +
          (hasId ? '' : '（这条规则没有写 id，HostGuard 自动叫它 ' + id + '）'));
      } else {
        seenIds[id] = index;
      }
      if (!hasId) addWarning(base + '.id', '这条规则没有 id，HostGuard 会叫它 "' + id + '"，建议写一个好认的名字');
    }
  });

  function checkMatch(node, path) {
    if (node.k !== 'object') {
      addError(path, 'match 必须是对象，现在是' + describeNode(node));
      return;
    }
    const set = {};
    node.props.forEach(function(p) {
      const v = p.value;
      const ppath = path + '.' + p.name;
      if (p.name === 'dialogueUp') {
        if (v.k !== 'bool') addError(ppath, 'dialogueUp 必须是 true 或 false，现在是' + describeNode(v));
        else set.dialogueUp = true;
        return;
      }
      if (MATCH_KEYS.indexOf(p.name) === -1) {
        addError(ppath, 'match 里不能用 "' + p.name + '"，只能用：' + MATCH_KEYS.join('、'));
        return;
      }
      if (v.k !== 'string' || v.v === '') {
        addError(ppath, p.name + ' 必须是非空字符串，现在是' + (v.k === 'string' ? '空字符串' : describeNode(v)));
        return;
      }
      set[p.name] = true;
      if (p.name === 'state') {
        if (STATES.indexOf(v.v) === -1) {
          addError(ppath, '不认识的状态 "' + v.v + '"（区分大小写），可用：' + STATES.join(' '));
        } else if (NEVER_MATCH_STATES.indexOf(v.v) !== -1) {
          addWarning(ppath, 'state 比较的是基础状态，写 ' + v.v + ' 永远匹配不上，这条规则不会生效');
        }
      }
    });
    if (Object.keys(set).length === 0) {
      addError(path, 'match 至少要有一个有效字段，否则会匹配所有情况');
    }
  }

  function checkAction(node, path) {
    if (node.k !== 'object') {
      addError(path, 'action 必须是对象，现在是' + describeNode(node));
      return;
    }
    const typeNode = getProp(node, 'type');
    if (!typeNode || typeNode.k !== 'string') {
      addError(path + '.type', '缺少 action.type（动作类型），或者它不是字符串');
      return;
    }
    const type = typeNode.v;
    if (ACTION_TYPES.indexOf(type) === -1) {
      addError(path + '.type', '不认识的动作 "' + type + '"，可用：' + ACTION_TYPES.join(' '));
      return;
    }

    switch (type) {
      case 'press_key': {
        const key = getProp(node, 'key');
        if (!key || key.k !== 'string') {
          addError(path + '.key', 'press_key 需要 key 参数（' + PRESS_KEYS.join(' ') + '）');
        } else if (PRESS_KEYS.indexOf(key.v) === -1) {
          addError(path + '.key', 'key 只能是 ' + PRESS_KEYS.join(' ') + ' 之一（区分大小写）');
        }
        break;
      }
      case 'choose': {
        const idx = getProp(node, 'index');
        const txt = getProp(node, 'textContains');
        if (!!idx === !!txt) {
          addError(path, 'choose 需要 index（第几个选项，从 0 开始）或 textContains（选项包含的文字），只能二选一');
        } else if (idx) {
          const v = int32Of(idx);
          if (v === null || v < 0 || v > LIMITS.chooseIndexMax) {
            addError(path + '.index', 'index 必须是 0 到 ' + LIMITS.chooseIndexMax + ' 的整数，现在是' + describeNode(idx));
          }
        } else if (txt.k !== 'string' || isBlank(txt.v)) {
          addError(path + '.textContains', 'textContains 必须是非空字符串');
        }
        break;
      }
      case 'warp':
      case 'park': {
        const loc = getProp(node, 'location');
        if (loc) {
          if (loc.k !== 'string' || isBlank(loc.v)) addError(path + '.location', 'location 必须是非空字符串（地图名）');
        } else if (type === 'warp') {
          addError(path + '.location', 'warp 需要 location（地图名，非空字符串）');
        }
        const tile = getProp(node, 'tile');
        if (!tile) {
          addError(path + '.tile', type + ' 需要 tile，形如 [x, y]');
        } else if (tile.k !== 'array' || tile.items.length !== 2 || tile.items.some(function(t) {
          const v = int32Of(t);
          return v === null || v < 0 || v > LIMITS.tileMax;
        })) {
          addError(path + '.tile', 'tile 必须是两个 0 到 ' + LIMITS.tileMax + ' 的整数，形如 [x, y]');
        }
        break;
      }
      case 'wait': {
        const sec = getProp(node, 'seconds');
        const v = int32Of(sec);
        if (!sec) {
          addError(path + '.seconds', 'wait 需要 seconds（等待秒数，1 到 ' + LIMITS.waitSecondsMax + ' 的整数）');
        } else if (v === null || v < LIMITS.waitSecondsMin || v > LIMITS.waitSecondsMax) {
          addError(path + '.seconds', 'seconds 必须是 ' + LIMITS.waitSecondsMin + ' 到 ' + LIMITS.waitSecondsMax + ' 的整数，现在是' + describeNode(sec));
        }
        break;
      }
      case 'notify': {
        const msg = getProp(node, 'message');
        if (!msg || msg.k !== 'string' || isBlank(msg.v)) {
          addError(path + '.message', 'notify 需要 message（通知内容，非空字符串）');
        } else if (msg.v.length > LIMITS.notifyMessageMax) {
          addError(path + '.message', 'message 太长：' + msg.v.length + ' 个字符，最多 ' + LIMITS.notifyMessageMax + ' 个');
        }
        break;
      }
      default:
        break;
    }

    const allowed = ACTION_PARAMS[type];
    node.props.forEach(function(p) {
      if (p.name !== 'type' && allowed.indexOf(p.name) === -1) {
        addError(path + '.' + p.name, '动作 ' + type + ' 用不到参数 "' + p.name + '"' +
          (allowed.length ? '（只能有 ' + allowed.join('、') + '）' : '（这个动作不带参数）'));
      }
    });
  }

  return result(parsed, list.length, version, bytes);
}

module.exports = {
  validateRulesText: validateRulesText,
  parseJsonNodes: parseJsonNodes,
  MAX_BYTES: MAX_BYTES,
  MAX_RULES: MAX_RULES,
  STATES: STATES,
  MATCH_KEYS: MATCH_KEYS,
  ACTION_TYPES: ACTION_TYPES,
  PRESS_KEYS: PRESS_KEYS,
  LIMITS: LIMITS,
};
