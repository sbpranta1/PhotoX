declare module 'heic-decode' {
  const decode: (opts: { buffer: Uint8Array | ArrayBuffer }) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>
  export default decode
}
