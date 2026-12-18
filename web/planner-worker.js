// Requests are serialized by this dedicated worker. Rust owns the graph and
// search index. No place names, routes or location fixes go over HTTP.
let core
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function copy(bytes) {
  const pointer = core.pilo_alloc(bytes.byteLength)
  new Uint8Array(core.memory.buffer, pointer, bytes.byteLength).set(bytes)
  return pointer
}

self.onmessage = async ({ data: { id, pack, body } }) => {
  try {
    if (pack) {
      const bytes = await (await fetch('./planner.wasm')).arrayBuffer()
      core = (await WebAssembly.instantiate(bytes)).instance.exports
      if (!core.pilo_init(copy(new Uint8Array(pack)), pack.byteLength))
        throw Error('Invalid region')
      self.postMessage({ id, result: pack }, [pack])
      return
    }
    const ptr = core.pilo_request(copy(encoder.encode(JSON.stringify(body) + '\0')))
    try {
      const bytes = new Uint8Array(core.memory.buffer, ptr)
      const result = JSON.parse(decoder.decode(bytes.subarray(0, bytes.indexOf(0))))
      if (result.error) throw Error(result.error)
      self.postMessage({ id, result })
    } finally {
      core.pilo_free(ptr)
    }
  } catch (e) {
    self.postMessage({ id, error: e.message })
  }
}
