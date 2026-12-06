const Readable = require('stream').Readable;
const Duplex = require("node:stream").Duplex;
const { Transform } = require('stream').Transform;
const PassThrough = require('stream').PassThrough;
const Sink = require('node:stream').Writable;
import Writable from '_stream_writable'; // manual
const wrap = require('_stream_wrap'); // manual
