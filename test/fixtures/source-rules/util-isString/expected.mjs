import util from "node:util";

const text = typeof value === "string" ? value : "";
const both = typeof first === "string" && typeof second === "string";
const negated = !(typeof first === "string");
const compared = (typeof first === "string") === (typeof second === "string");
const awaited = typeof (await load()) === "string";
const sum = typeof (a + b) === "string";
const inner = typeof (typeof a === "string") === "string";
