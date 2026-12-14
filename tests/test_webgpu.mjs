import assert from "node:assert/strict";
import "../web/table-talk.js";

const {signal} = new AbortController();
const probe = info => TioTalk.gpuAvailable(signal, {requestAdapter: async () => info});
assert.equal(await probe(null), false);
assert.equal(await probe({info:{isFallbackAdapter:true}}), false);
assert.equal(await probe({info:{architecture:"swiftshader"}}), false);
assert.equal(await probe({info:{vendor:"hardware"}}), true);
assert.equal(await TioTalk.gpuAvailable(signal, {requestAdapter:async()=>{throw Error("Unavailable");}}), false);

async function startup(mode) {
  const calls = [], weights = {}, control = new AbortController();
  class TestEngine {
    constructor(paths, config) { this.logger = config.logger; }
    async loadModel(source, options) {
      assert.equal(source, weights);
      this.gpu = options.n_gpu_layers !== 0;
      calls.push(this.gpu ? "GPU" : "CPU");
      if (!this.gpu) return;
      if (mode === "load failure") throw Error("GPU load failure");
      if (mode === "cancel") control.abort();
      this.logger.log("load_tensors: offloaded " + (mode === "silent CPU" ? "0" : "29") + "/29 layers to GPU");
    }
    async createChatCompletion() {
      calls.push("probe");
      if (this.gpu && mode === "test failure") throw Error("GPU test failed");
      return {choices:[{message:{content:"Hello"}}]};
    }
    async exit() { calls.push("exit"); }
  }
  const task = TioTalk.boot(TestEngine, weights, mode !== "CPU only", control.signal, () => {});
  if (mode === "cancel") {
    await assert.rejects(task, {name:"AbortError"});
    assert.deepEqual(calls, ["GPU","exit"]);
  } else {
    assert.equal((await task).gpu, mode === "GPU");
  }
  return calls;
}
assert.deepEqual(await startup("CPU only"), ["CPU","probe"]);
assert.deepEqual(await startup("GPU"), ["GPU","probe"]);
assert.deepEqual(await startup("silent CPU"), ["GPU","probe"]);
assert.deepEqual(await startup("load failure"), ["GPU","exit","CPU","probe"]);
assert.deepEqual(await startup("test failure"), ["GPU","probe","exit","CPU","probe"]);
await startup("cancel");
console.log("WebGPU selection, reporting, cancellation and CPU fallback passed");
