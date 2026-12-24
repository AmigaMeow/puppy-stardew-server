const assert = require('assert');
const { validateRulesText, MAX_BYTES, MAX_RULES } = require('../api/hostguard-rules');

function rules(list, extra) {
  return JSON.stringify(Object.assign({ version: 3, rules: list }, extra || {}), null, 2);
}

function errorPaths(result) {
  return result.errors.map(function(e) { return e.path; });
}

function expectError(text, pathPart, msgPart) {
  const r = validateRulesText(text);
  assert.strictEqual(r.valid, false, 'expected invalid: ' + text.slice(0, 200));
  const hit = r.errors.some(function(e) {
    return (pathPart === undefined || e.path.indexOf(pathPart) !== -1) &&
      (msgPart === undefined || e.message.indexOf(msgPart) !== -1);
  });
  assert.ok(hit, 'no error matching path=' + pathPart + ' msg=' + msgPart + ' in ' + JSON.stringify(r.errors));
  return r;
}

test('accepts the contract example', function() {
  const r = validateRulesText(rules([
    { id: 'ship-menu', match: { menuType: 'ShippingMenu' }, action: { type: 'confirm_menu' }, note: '...' },
  ]));
  assert.strictEqual(r.valid, true, JSON.stringify(r.errors));
  assert.strictEqual(r.ruleCount, 1);
  assert.strictEqual(r.version, 3);
  assert.deepStrictEqual(r.warnings, []);
});

test('accepts every action type with its parameters', function() {
  const r = validateRulesText(rules([
    { id: 'a', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } },
    { id: 'b', match: { menuType: 'X' }, action: { type: 'close_menu' } },
    { id: 'c', match: { menuType: 'X' }, action: { type: 'press_key', key: 'Escape' } },
    { id: 'd', match: { eventId: '123' }, action: { type: 'skip_event' } },
    { id: 'e', match: { dialogueUp: true }, action: { type: 'advance_dialogue' } },
    { id: 'f', match: { menuType: 'DialogueBox' }, action: { type: 'choose', index: 0 } },
    { id: 'g', match: { menuType: 'DialogueBox' }, action: { type: 'choose', textContains: '是' } },
    { id: 'h', match: { location: 'Desert' }, action: { type: 'warp', location: 'Farm', tile: [64, 15] } },
    { id: 'i', match: { festivalId: 'spring13' }, action: { type: 'park', location: 'Town', tile: [0, 0] } },
    { id: 'i2', match: { festivalId: 'fall16' }, action: { type: 'park', tile: [10000, 10000] } },
    { id: 'j', match: { minigame: 'Fishing' }, action: { type: 'wait', seconds: 3600 } },
    { id: 'k', match: { state: 'IN_EVENT' }, action: { type: 'escalate' } },
    { id: 'l', match: { state: 'IN_FESTIVAL' }, action: { type: 'notify', message: '房' + 'x'.repeat(199) } },
    { id: 'm', enabled: false, match: { menuType: 'Y' }, action: { type: 'choose', index: 20 } },
  ], { note: '任意内容' }));
  assert.strictEqual(r.valid, true, JSON.stringify(r.errors));
  assert.strictEqual(r.ruleCount, 14);
  assert.deepStrictEqual(r.warnings, []);
});

test('accepts an empty rules array and a UTF-8 BOM', function() {
  assert.strictEqual(validateRulesText('{"version":1,"rules":[]}').valid, true);
  assert.strictEqual(validateRulesText('﻿{"version":1,"rules":[]}').valid, true);
});

test('rejects broken JSON with a Chinese message', function() {
  const r = expectError('{"version": 1, "rules": [ }', '', '不是合法的 JSON');
  assert.strictEqual(r.parsed, null);
  expectError('{"version": 1,', '', '不是合法的 JSON');
});

test('reports line and column for JSON syntax errors when the engine gives a position', function() {
  const r = validateRulesText('{\n  "version": 1,\n  "rules": [,]\n}');
  assert.strictEqual(r.valid, false);
  assert.ok(/不是合法的 JSON/.test(r.errors[0].message));
});

test('rejects empty text and non-string input', function() {
  expectError('', '', '空的');
  expectError('   \n ', '', '空的');
  assert.strictEqual(validateRulesText(null).valid, false);
  assert.strictEqual(validateRulesText({ version: 1 }).valid, false);
});

test('top level must be an object with numeric version and rules array', function() {
  expectError('[]', '', '最外层');
  expectError('"x"', '', '最外层');
  expectError('{"rules":[]}', 'version', '缺少 version');
  expectError('{"version":"3","rules":[]}', 'version', '整数');
  expectError('{"version":1.5,"rules":[]}', 'version', '整数');
  expectError('{"version":-1,"rules":[]}', 'version', '整数');
  expectError('{"version":1}', 'rules', '缺少 rules');
  expectError('{"version":1,"rules":{}}', 'rules', '必须是数组');
});

test('unknown top-level / rule / action keys are errors, like HostGuard', function() {
  expectError(JSON.stringify({ version: 1, rules: [], extra: 1 }), 'extra', '不认识的顶层字段');
  expectError(rules([{ id: 'a', when: 1, match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }]), 'rules[0].when', '不认识的字段');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu', key: 'Y' } }]), 'rules[0].action.key', '用不到参数');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'wait', seconds: 5, extra: true } }]), 'rules[0].action.extra');
  // note (top level, any value) and enabled (true/false) are allowed.
  assert.strictEqual(validateRulesText(JSON.stringify({ version: 1, note: { any: 1 }, rules: [
    { id: 'a', enabled: true, note: 'x', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }] })).valid, true);
  expectError(rules([{ id: 'a', enabled: 'yes', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }]), 'rules[0].enabled', 'true 或 false');
});

test('rule shape: object, id optional (HostGuard names it rule-N), unique, non-blank', function() {
  expectError(rules([1]), 'rules[0]', '必须是对象');
  const noId = validateRulesText(rules([{ match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }]));
  assert.strictEqual(noId.valid, true, JSON.stringify(noId.errors));
  assert.ok(noId.warnings.some(function(w) { return w.path === 'rules[0].id' && /rule-0/.test(w.message); }));
  expectError(rules([{ id: '', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }]), 'rules[0].id', '非空');
  expectError(rules([{ id: ' \u3000', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }]), 'rules[0].id', '非空');
  expectError(rules([
    { id: 'x', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } },
    { id: 'x', match: { state: 'IN_EVENT' }, action: { type: 'skip_event' } },
  ]), 'rules[1].id', '重复');
  // A missing id becomes rule-<index> and can clash with a written one.
  expectError(rules([
    { id: 'rule-1', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } },
    { match: { state: 'IN_EVENT' }, action: { type: 'skip_event' } },
  ]), 'rules[1].id', '重复');
  expectError(rules([{ id: 'a', note: 5, match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }]), 'rules[0].note');
});

test('match keys whitelist and value types', function() {
  expectError(rules([{ id: 'a', action: { type: 'confirm_menu' } }]), 'rules[0].match', '缺少 match');
  expectError(rules([{ id: 'a', match: [], action: { type: 'confirm_menu' } }]), 'rules[0].match', '必须是对象');
  expectError(rules([{ id: 'a', match: {}, action: { type: 'confirm_menu' } }]), 'rules[0].match', '至少要有一个');
  expectError(rules([{ id: 'a', match: { menu: 'X' }, action: { type: 'confirm_menu' } }]), 'rules[0].match.menu', '不能用');
  expectError(rules([{ id: 'a', match: { menuType: 5 }, action: { type: 'confirm_menu' } }]), 'rules[0].match.menuType', '字符串');
  expectError(rules([{ id: 'a', match: { menuType: '' }, action: { type: 'confirm_menu' } }]), 'rules[0].match.menuType', '空字符串');
  expectError(rules([{ id: 'a', match: { dialogueUp: 'true' }, action: { type: 'advance_dialogue' } }]), 'rules[0].match.dialogueUp', 'true 或 false');
  expectError(rules([{ id: 'a', match: { menuType: null }, action: { type: 'confirm_menu' } }]), 'rules[0].match.menuType');
});

test('action type whitelist', function() {
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' } }]), 'rules[0].action', '缺少 action');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: 'confirm_menu' }]), 'rules[0].action', '必须是对象');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: {} }]), 'rules[0].action.type', '缺少 action.type');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'shutdown' } }]), 'rules[0].action.type', '不认识的动作');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'CONFIRM_MENU' } }]), 'rules[0].action.type');
});

test('press_key key whitelist (case sensitive)', function() {
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'press_key' } }]), 'action.key', '需要 key');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'press_key', key: 'F4' } }]), 'action.key');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'press_key', key: 'escape' } }]), 'action.key');
  ['Escape', 'Enter', 'Space', 'Y', 'N'].forEach(function(key) {
    const r = validateRulesText(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'press_key', key: key } }]));
    assert.strictEqual(r.valid, true, key);
  });
});

test('required params per action', function() {
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'choose' } }]), 'action', 'index');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'choose', index: -1 } }]), 'action.index');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'choose', index: 1.5 } }]), 'action.index');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'choose', textContains: '' } }]), 'action.textContains');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'warp', tile: [1, 2] } }]), 'action.location');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'warp', location: 'Farm' } }]), 'action.tile', '需要 tile');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'park', location: 'Farm', tile: [1] } }]), 'action.tile');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'park', location: 'Farm', tile: ['1', 2] } }]), 'action.tile');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'wait' } }]), 'action.seconds', '需要 seconds');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'wait', seconds: 0 } }]), 'action.seconds');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'wait', seconds: '5' } }]), 'action.seconds');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'notify' } }]), 'action.message');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'notify', message: '  ' } }]), 'action.message');
});

function expectWarningOnly(text, pathPart, msgPart) {
  const r = validateRulesText(text);
  assert.strictEqual(r.valid, true, JSON.stringify(r.errors));
  const hit = r.warnings.some(function(w) {
    return w.path.indexOf(pathPart) !== -1 && (msgPart === undefined || w.message.indexOf(msgPart) !== -1);
  });
  assert.ok(hit, 'no warning ' + pathPart + ' in ' + JSON.stringify(r.warnings));
}

test('HostGuard limits are errors; states that can never match are only warnings', function() {
  expectError(rules([{ id: 'a', match: { state: 'in_menu' }, action: { type: 'confirm_menu' } }]), 'rules[0].match.state', '不认识的状态');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'wait', seconds: 3601 } }]), 'action.seconds');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'wait', seconds: 2.5 } }]), 'action.seconds');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'choose', index: 21 } }]), 'action.index');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'notify', message: 'x'.repeat(201) } }]), 'action.message', '太长');
  expectError(rules([{ id: 'a', match: { state: 'IN_MENU' }, action: { type: 'park', tile: [0, 10001] } }]), 'action.tile');
  expectWarningOnly(rules([{ id: 'a', match: { state: 'STUCK' }, action: { type: 'escalate' } }]), 'rules[0].match.state', '永远匹配不上');
  expectWarningOnly(rules([{ id: 'a', match: { state: 'SAFE_MODE' }, action: { type: 'escalate' } }]), 'rules[0].match.state');
  // Long ids are fine for HostGuard.
  assert.strictEqual(validateRulesText(rules([{ id: 'x'.repeat(300), match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } }])).valid, true);
});

test('file size limit is 256 KB', function() {
  const big = '{"version":1,"rules":[],"pad":"' + 'x'.repeat(MAX_BYTES) + '"}';
  expectError(big, '', '文件太大');
  // multibyte characters count as bytes, not characters
  const zh = '{"version":1,"rules":[],"pad":"' + '中'.repeat(Math.ceil(MAX_BYTES / 3) + 10) + '"}';
  expectError(zh, '', '文件太大');
});

test('at most 500 rules', function() {
  const list = [];
  for (let i = 0; i < MAX_RULES; i++) list.push({ id: 'r' + i, match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } });
  assert.strictEqual(validateRulesText(rules(list)).valid, true);
  list.push({ id: 'one-more', match: { state: 'IN_MENU' }, action: { type: 'confirm_menu' } });
  expectError(rules(list), 'rules', '规则太多');
});

test('error list is capped and says so', function() {
  const list = [];
  for (let i = 0; i < 300; i++) list.push({ id: 'r' + i, match: {}, action: { type: 'nope' } });
  const r = validateRulesText(rules(list));
  assert.strictEqual(r.valid, false);
  assert.ok(r.errors.length <= 101);
  assert.ok(/错误太多/.test(r.errors[r.errors.length - 1].message));
});

test('all error messages are Chinese', function() {
  const r = validateRulesText(rules([{ id: 1, match: { foo: 1 }, action: { type: 'press_key', key: 'Q' } }], { version: 'x', extra: 1 }));
  assert.ok(r.errors.length >= 3);
  r.errors.forEach(function(e) {
    assert.ok(/[一-鿿]/.test(e.message), 'not Chinese: ' + e.message);
  });
  assert.ok(errorPaths(r).indexOf('version') !== -1);
});

// ---------------------------------------------------------------------------------------------
// Parity with HostGuard.Core (src/HostGuard.Core/RuleTable.cs). The first block mirrors
// EachBadCaseRejectsWholeFile in tests/HostGuard.Core.Tests/RuleAndFingerprintTests.cs; the rest
// are further cases read off RuleTable.Parse.

function R(rule) { return '{"version":3,"rules":[' + rule + ']}'; }
const GOOD = '{"id":"ok","match":{"menuType":"M"},"action":{"type":"confirm_menu"}}';

const CORE_BAD = {
  'broken json': '{"version":3,"rules":[',
  'root not object': '[]',
  'missing version': '{"rules":[]}',
  'version zero': '{"version":0,"rules":[]}',
  'rules not array': '{"version":3,"rules":{}}',
  'unknown top field': '{"version":3,"rules":[],"x":1}',
  'rule not object': R('1'),
  'missing match': R('{"id":"x","action":{"type":"confirm_menu"}}'),
  'missing action': R('{"id":"x","match":{"menuType":"M"}}'),
  'unknown action': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"explode"}}'),
  'action without type': R('{"id":"x","match":{"menuType":"M"},"action":{}}'),
  'press_key no key': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"press_key"}}'),
  'press_key bad key': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"press_key","key":"F1"}}'),
  'press_key wrong case': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"press_key","key":"escape"}}'),
  'choose neither': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose"}}'),
  'choose both': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose","index":0,"textContains":"a"}}'),
  'choose negative': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose","index":-1}}'),
  'warp no location': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"warp","tile":[1,2]}}'),
  'warp bad tile': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"warp","location":"Farm","tile":[1]}}'),
  'park no tile': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park"}}'),
  'wait no seconds': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait"}}'),
  'wait zero': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":0}}'),
  'notify no message': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"notify"}}'),
  'extra action field': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"confirm_menu","key":"Y"}}'),
  'unknown match field': R('{"id":"x","match":{"menu":"M"},"action":{"type":"confirm_menu"}}'),
  'empty match': R('{"id":"x","match":{},"action":{"type":"confirm_menu"}}'),
  'bad state': R('{"id":"x","match":{"state":"in_menu"},"action":{"type":"confirm_menu"}}'),
  'dialogueUp not bool': R('{"id":"x","match":{"dialogueUp":"yes"},"action":{"type":"confirm_menu"}}'),
  'duplicate id': R(GOOD + ',' + GOOD),
  'unknown rule field': R('{"id":"x","when":1,"match":{"menuType":"M"},"action":{"type":"confirm_menu"}}'),
  'one bad rule rejects the good one too': R(GOOD + ',{"id":"y","match":{"menuType":"M"},"action":{"type":"explode"}}'),

  // Further cases from RuleTable.Parse.
  'version negative': '{"version":-1,"rules":[]}',
  'version not integer literal': '{"version":3.0,"rules":[]}',
  'version exponent': '{"version":3e0,"rules":[]}',
  'version string': '{"version":"3","rules":[]}',
  'version over int32': '{"version":2147483648,"rules":[]}',
  'version null': '{"version":null,"rules":[]}',
  'missing rules': '{"version":3}',
  'id blank': R('{"id":"  ","match":{"menuType":"M"},"action":{"type":"confirm_menu"}}'),
  'id number': R('{"id":5,"match":{"menuType":"M"},"action":{"type":"confirm_menu"}}'),
  'note not string': R('{"id":"x","note":1,"match":{"menuType":"M"},"action":{"type":"confirm_menu"}}'),
  'enabled not bool': R('{"id":"x","enabled":1,"match":{"menuType":"M"},"action":{"type":"confirm_menu"}}'),
  'match not object': R('{"id":"x","match":[],"action":{"type":"confirm_menu"}}'),
  'match null': R('{"id":"x","match":null,"action":{"type":"confirm_menu"}}'),
  'match empty string': R('{"id":"x","match":{"menuType":""},"action":{"type":"confirm_menu"}}'),
  'match null value': R('{"id":"x","match":{"menuType":null},"action":{"type":"confirm_menu"}}'),
  'match number value': R('{"id":"x","match":{"location":5},"action":{"type":"confirm_menu"}}'),
  'action not object': R('{"id":"x","match":{"menuType":"M"},"action":"confirm_menu"}'),
  'action type number': R('{"id":"x","match":{"menuType":"M"},"action":{"type":1}}'),
  'action type wrong case': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"Confirm_Menu"}}'),
  'press_key numeric key': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"press_key","key":"0"}}'),
  'press_key padded key': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"press_key","key":" Escape"}}'),
  'choose index 21': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose","index":21}}'),
  'choose index 1.0': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose","index":1.0}}'),
  'choose index null': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose","index":null}}'),
  'choose text blank': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose","textContains":" "}}'),
  'warp location blank': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"warp","location":"  ","tile":[1,2]}}'),
  'park location null': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park","location":null,"tile":[1,2]}}'),
  'tile three numbers': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park","tile":[1,2,3]}}'),
  'tile negative': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park","tile":[-1,2]}}'),
  'tile too big': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park","tile":[1,10001]}}'),
  'tile fraction': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park","tile":[1.5,2]}}'),
  'tile not array': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park","tile":"1,2"}}'),
  'wait fraction': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":2.5}}'),
  'wait 5.0': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":5.0}}'),
  'wait too long': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":3601}}'),
  'wait string': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":"5"}}'),
  'notify blank': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"notify","message":" \u3000"}}'),
  'notify 201 chars': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"notify","message":"' + 'x'.repeat(201) + '"}}'),
  'notify extra param': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"notify","message":"m","level":"warn"}}'),
  'escalate with param': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"escalate","seconds":1}}'),
  'duplicate extra key': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":5,"seconds2":1}}'),
  'duplicate key, last one bad': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":5,"seconds":0}}'),
  'unterminated comment': '{"version":3,"rules":[]} /* x',
  'two trailing commas': '{"version":3,"rules":[1,,]}',
  'empty array with comma': '{"version":3,"rules":[,]}',
  'single quotes': "{'version':3,'rules':[]}",
  'leading zero': '{"version":03,"rules":[]}',
  'control char in string': '{"version":3,"rules":[],"note":"a\tb"}',
  'lone surrogate escape': '{"version":3,"rules":[],"note":"\\ud800"}',
  'nested deeper than 64': '{"version":3,"rules":[],"note":' + '['.repeat(64) + ']'.repeat(64) + '}',
  'text after the object': '{"version":3,"rules":[]} {}',
  'comment only': '// nothing here',
};

const CORE_GOOD = {
  'core ValidRuleTableParses': R(
    '{"id":"a","match":{"menuType":"M"},"action":{"type":"confirm_menu"}},' +
    '{"id":"b","match":{"state":"IN_MENU","dialogueUp":true},"action":{"type":"press_key","key":"Escape"}},' +
    '{"id":"c","match":{"eventId":"e"},"action":{"type":"choose","textContains":"ok"}},' +
    '{"id":"d","match":{"festivalId":"f"},"action":{"type":"park","tile":[1,2]}},' +
    '{"id":"e","match":{"location":"L"},"action":{"type":"warp","location":"Farm","tile":[3,4]}},' +
    '{"id":"f","match":{"minigame":"G"},"action":{"type":"wait","seconds":5}},' +
    '{"id":"g","match":{"menuType":"N"},"action":{"type":"notify","message":"hi"}},' +
    '{"id":"h","match":{"menuType":"O"},"action":{"type":"escalate"}},' +
    '{"id":"i","match":{"menuType":"P"},"action":{"type":"choose","index":1}},' +
    '{"id":"j","match":{"menuType":"Q"},"action":{"type":"skip_event"}},' +
    '{"id":"k","match":{"menuType":"S"},"action":{"type":"advance_dialogue"}},' +
    '{"id":"l","match":{"menuType":"T"},"action":{"type":"close_menu"}}'),
  'comments and trailing commas': '// HostGuard rules\n{\n  "version": 3, /* block */\n  "rules": [\n    ' + GOOD + ', // trailing\n  ],\n}\n',
  'no id (named rule-0)': R('{"match":{"menuType":"M"},"action":{"type":"confirm_menu"}}'),
  'match string may be blank but not empty': R('{"id":"x","match":{"menuType":" "},"action":{"type":"confirm_menu"}}'),
  'duplicate key, last one good': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"wait","seconds":0,"seconds":5}}'),
  'park without location': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"park","tile":[0,10000]}}'),
  'index and int limits': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"choose","index":20}},{"id":"y","match":{"menuType":"M"},"action":{"type":"wait","seconds":3600}}'),
  'version int32 max': '{"version":2147483647,"rules":[]}',
  'top-level note any value': '{"version":1,"note":[1,{"a":null}],"rules":[]}',
  'notify exactly 200': R('{"id":"x","match":{"menuType":"M"},"action":{"type":"notify","message":"' + '中'.repeat(200) + '"}}'),
  'escaped key names': '{"\\u0076ersion":3,"rules":[]}',
  'nested exactly 64': '{"version":3,"rules":[],"note":' + '['.repeat(63) + ']'.repeat(63) + '}',
  'never-matching state is fine': R('{"id":"x","match":{"state":"RECOVERING"},"action":{"type":"escalate"}}'),
};

test('core parity: every case HostGuard.Core rejects is rejected', function() {
  Object.keys(CORE_BAD).forEach(function(name) {
    const r = validateRulesText(CORE_BAD[name]);
    assert.strictEqual(r.valid, false, 'should be rejected: ' + name);
    assert.ok(r.errors.length > 0, name);
    r.errors.forEach(function(e) { assert.ok(/[一-鿿]/.test(e.message), name + ': not Chinese: ' + e.message); });
  });
});

test('core parity: every case HostGuard.Core accepts is accepted', function() {
  Object.keys(CORE_GOOD).forEach(function(name) {
    const r = validateRulesText(CORE_GOOD[name]);
    assert.strictEqual(r.valid, true, name + ': ' + JSON.stringify(r.errors));
  });
  const c = validateRulesText(CORE_GOOD['comments and trailing commas']);
  assert.strictEqual(c.version, 3);
  assert.strictEqual(c.ruleCount, 1);
  assert.strictEqual(c.parsed.rules[0].id, 'ok');
  const d = validateRulesText(CORE_GOOD['duplicate key, last one good']);
  assert.strictEqual(d.parsed.rules[0].action.seconds, 5);
});

test('the shipped default rules.json files pass', function() {
  const fs = require('fs');
  const path = require('path');
  const files = [
    path.join(__dirname, '..', '..', '..', 'src', 'HostGuard', 'rules.json'),
    path.join(__dirname, '..', '..', 'mods', 'HostGuard', 'rules.json'),
  ];
  let checked = 0;
  files.forEach(function(f) {
    if (!fs.existsSync(f)) return;
    const r = validateRulesText(fs.readFileSync(f, 'utf8'));
    assert.strictEqual(r.valid, true, f + ': ' + JSON.stringify(r.errors));
    assert.ok(r.ruleCount > 0, f);
    checked++;
  });
  assert.ok(checked >= 1, 'src/HostGuard/rules.json not found');
});
