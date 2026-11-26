'use strict';
// Babel plugin `perfkit-cli/babel`: replaces `process.env.PERF_*` with the value the build was started with,
// as a literal, so the flag is a bundle-time constant. It works for Expo (babel-preset-expo only inlines
// EXPO_PUBLIC_*) and bare React Native (Metro inlines nothing). With `PERF_MOCKING` unset the guard in the app
// becomes `undefined === "1"` and Metro drops the interceptor from the bundle.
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

  const visit = (path) => {
    const { node, parent } = path;
    if (!isProcessEnv(node.object)) return;
    if (t.isAssignmentExpression(parent) && parent.left === node) return;
    if (t.isUpdateExpression(parent) || (t.isUnaryExpression(parent, { operator: 'delete' }))) return;
    const key = keyOf(node);
    if (key === undefined || !key.startsWith(PREFIX)) return;
    const value = process.env[key];
    path.replaceWith(value === undefined ? t.identifier('undefined') : t.stringLiteral(value));
  };

  return {
    name: 'perf-inline-env',
    visitor: { MemberExpression: visit, OptionalMemberExpression: visit },
  };
};
