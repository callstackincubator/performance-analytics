'use strict';
// Babel plugin `perfkit-cli/babel`: replaces `process.env.PERF_*` with the value the build was started with,
// as a literal, so the flag is a bundle-time constant. It works for Expo (babel-preset-expo only inlines
// EXPO_PUBLIC_*) and bare React Native (Metro inlines nothing). With `PERF_MOCKING` unset the guard in the app
// becomes `undefined === "1"`, and the plugin removes that `if` so its require()s never reach Metro. A dev
// bundle resolves every require() it sees, guarded or not, so without this a normal build would fail on
// files only `perfkit-cli build` writes.
// CommonJS on purpose: Babel loads plugins with require() from babel.config.js.

const PREFIX = 'PERF_';

module.exports = function perfInlineEnv(api) {
  const t = api.types;

  const isProcessEnv = (node) =>
    t.isMemberExpression(node) &&
    t.isIdentifier(node.object, { name: 'process' }) &&
    ((!node.computed && t.isIdentifier(node.property, { name: 'env' })) || (node.computed && t.isStringLiteral(node.property, { value: 'env' })));

  const keyOf = (node) => {
    if (!node.computed && t.isIdentifier(node.property)) return node.property.name;
    if (node.computed && t.isStringLiteral(node.property)) return node.property.value;
    return undefined;
  };

  // Literals this plugin wrote, so only an `if` that tests a PERF_* flag is folded.
  const inlined = new WeakSet();

  const visit = (path) => {
    const { node, parent } = path;
    if (!isProcessEnv(node.object)) return;
    if (t.isAssignmentExpression(parent) && parent.left === node) return;
    if (t.isUpdateExpression(parent) || (t.isUnaryExpression(parent, { operator: 'delete' }))) return;
    const key = keyOf(node);
    if (key === undefined || !key.startsWith(PREFIX)) return;
    const value = process.env[key];
    const literal = value === undefined ? t.identifier('undefined') : t.stringLiteral(value);
    inlined.add(literal);
    path.replaceWith(literal);
  };

  const testsFlag = (test) => {
    if (inlined.has(test.node)) return true;
    let found = false;
    test.traverse({
      enter(p) {
        if (inlined.has(p.node)) {
          found = true;
          p.stop();
        }
      },
    });
    return found;
  };

  // Drop the branch a constant-false flag guard can never take (the else branch, if any, stays as a block).
  const foldIf = (path) => {
    const test = path.get('test');
    if (!testsFlag(test)) return;
    const result = test.evaluate();
    if (!result.confident || result.value) return;
    if (path.node.alternate) path.replaceWith(path.node.alternate);
    else path.remove();
  };

  return {
    name: 'perf-inline-env',
    visitor: { MemberExpression: visit, OptionalMemberExpression: visit, IfStatement: { exit: foldIf } },
  };
};
