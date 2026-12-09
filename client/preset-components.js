// A legacy slot stores one name; merged slots store an ordered list of names.
export function presetComponentNames(value) {
  const names = Array.isArray(value) ? value : [value];
  return names.filter((name) => typeof name === 'string' && name.length > 0);
}
