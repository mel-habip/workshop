// Supersets: exercises done back to back, resting only after each round. Shared by the server and the screens.
// Pure functions on a list of exercises in display order, each with `superset`: a number shared by the
// neighbours it is grouped with, or null.

/** Same list, groups renumbered 1, 2... A group is a run of 2+ neighbours; anything else is no superset. */
export function tidySupersets(list) {
  const out = list.map((x) => ({ ...x, superset: null }));
  let next = 1;
  for (let i = 0; i < list.length;) {
    let j = i + 1;
    if (list[i].superset != null) while (j < list.length && list[j].superset === list[i].superset) j++;
    if (j - i > 1) { for (let k = i; k < j; k++) out[k].superset = next; next++; }
    i = j;
  }
  return out;
}

/** [start, end) of the superset (or the single exercise) at index i of a tidy list. */
export function blockAt(list, i) {
  const g = list[i].superset;
  let a = i;
  let b = i + 1;
  if (g != null) {
    while (a > 0 && list[a - 1].superset === g) a--;
    while (b < list.length && list[b].superset === g) b++;
  }
  return [a, b];
}

/** Move exercise i up (-1) or down (1): inside its superset first, then the whole superset past its neighbour. Null at the end. */
export function moveInList(list, i, dir) {
  const [a, b] = blockAt(list, i);
  const j = i + dir;
  if (j >= a && j < b) {
    const out = [...list];
    [out[i], out[j]] = [out[j], out[i]];
    return out;
  }
  if (dir < 0 ? a === 0 : b === list.length) return null;
  const [c, d] = blockAt(list, dir < 0 ? a - 1 : b);
  const [from, mid, to] = dir < 0 ? [c, a, b] : [a, b, d];
  return [...list.slice(0, from), ...list.slice(mid, to), ...list.slice(from, mid), ...list.slice(to)];
}

/** Join exercise i with the next one, or split them when they are already together. */
export function toggleLink(list, i) {
  if (i < 0 || i + 1 >= list.length) return list;
  const together = list[i].superset != null && list[i].superset === list[i + 1].superset;
  const [a, b] = blockAt(list, i);
  const end = together ? b : blockAt(list, i + 1)[1];
  return tidySupersets(list.map((x, k) => {
    if (together) return k > i && k < end ? { ...x, superset: -1 } : x;
    return k >= a && k < end ? { ...x, superset: -1 } : x;
  }));
}

/** Make `ids` (2+) one superset, placed where the first of them stands; fewer than 2 just frees them. */
export function setGroup(list, ids) {
  const chosen = list.filter((x) => ids.includes(x.exercise_id)).map((x) => ({ ...x, superset: ids.length > 1 ? -1 : null }));
  const out = list.filter((x) => !ids.includes(x.exercise_id));
  let at = Math.max(0, list.findIndex((x) => ids.includes(x.exercise_id)));
  // Never in the middle of another superset: that would split it.
  while (at > 0 && at < out.length && out[at].superset != null && out[at].superset === out[at - 1].superset) at++;
  out.splice(at, 0, ...chosen);
  return tidySupersets(out);
}

/** "A1", "A2", "B1"... per exercise, null outside a superset. */
export function supersetLabels(list) {
  return list.map((x, i) => (x.superset == null ? null : `${String.fromCharCode(64 + x.superset)}${i - blockAt(list, i)[0] + 1}`));
}

/**
 * What comes after a working set of exercise `exId`? `done(x)` = working sets logged, `left(x)` = planned ones to go (null = no plan).
 * { next, rest }: rest is false in the middle of a round. Null when the exercise is not in a superset.
 */
export function afterSet(list, exId, done, left) {
  const i = list.findIndex((x) => x.exercise_id === exId);
  if (i < 0 || list[i].superset == null) return null;
  const [a, b] = blockAt(list, i);
  const group = list.slice(a, b);
  const at = i - a;
  const open = (x) => left(x) === null || left(x) > 0;
  const others = [...group.slice(at + 1), ...group.slice(0, at)];
  const behind = others.find((x) => done(x) < done(list[i]) && open(x));
  if (behind) return { next: behind, rest: false };
  return { next: group.find(open) || null, rest: true };
}
