import util, { isString } from "node:util";

const text = isString(value) ? value : "";
const both = isString(first) && isString(second);
const negated = !isString(first);
const compared = isString(first) === isString(second);
const awaited = isString(await load());
const sum = util.isString(a + b);
const inner = util.isString(util.isString(a));
