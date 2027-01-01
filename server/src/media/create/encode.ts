/**
 * Raw RGB frames in, H.264 MP4 out. The renderers draw every frame themselves (sub-pixel exact, so slow
 * zooms never wobble) and pipe them to ffmpeg. With NVIDIA hardware encoding chosen on the Video
 * transcoding page the GPU encodes; otherwise, or when the GPU refuses, libx264 does.
 */
import { getSettings } from '../../lib/settings'
import { ffmpegPath, runTool } from '../video'

export type Encoder = 'libx264' | 'h264_nvenc'

export type EncodeInput = { width: number; height: number; fps: number; output: string; encoder: Encoder; audio?: string | null; quality?: 'high' | 'normal' }

/** ffmpeg arguments (without the binary). Pure, so it can be unit tested. */
export function encodeArgs({ width, height, fps, output, encoder, audio, quality = 'high' }: EncodeInput): string[] {
  const video = encoder === 'h264_nvenc'
    ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', quality === 'high' ? '21' : '25', '-b:v', '0']
    : ['-c:v', 'libx264', '-preset', 'fast', '-crf', quality === 'high' ? '20' : '23', '-threads', '4']
  return [
    '-nostdin', '-y', '-hide_banner', '-v', 'error', '-nostats',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0',
    ...(audio ? ['-i', audio] : []),
    '-map', '0:v:0', ...(audio ? ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '160k', '-shortest'] : ['-an']),
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    ...video, '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-g', String(fps * 2),
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', output,
  ]
}

let nvencOk: Promise<boolean> | null = null
/** One tiny test encode, remembered for the life of the process. */
const nvencWorks = (ffmpeg: string) => (nvencOk ??= runTool([ffmpeg, '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2',
  '-c:v', 'h264_nvenc', '-f', 'null', '-'], 30_000).then((r) => r.code === 0).catch(() => false))

export async function pickEncoder(): Promise<Encoder> {
  const ffmpeg = ffmpegPath()
  if (!ffmpeg) return 'libx264'
  // No settings (database not open, as in the unit tests) means the plain software encoder.
  const accel = await getSettings().then((s) => s.transcode.accel, () => 'none')
  return accel === 'nvenc' && (await nvencWorks(ffmpeg)) ? 'h264_nvenc' : 'libx264'
}

/** An ffmpeg process taking frames on stdin. */
export class FrameSink {
  private proc: ReturnType<typeof Bun.spawn> & { stdin: any }
  private errText: Promise<string>
  frames = 0
  constructor(args: string[]) {
    const ffmpeg = ffmpegPath()
    if (!ffmpeg) throw new Error('ffmpeg is not installed on this server')
    this.proc = Bun.spawn([ffmpeg, ...args], { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' }) as any
    this.errText = new Response(this.proc.stderr as ReadableStream).text()
  }
  async write(frame: Uint8Array) {
    if (this.proc.exitCode !== null) throw new Error(`ffmpeg stopped early: ${(await this.errText).trim().split('\n').pop() ?? ''}`)
    this.proc.stdin.write(frame)
    await this.proc.stdin.flush()
    this.frames++
  }
  async finish(): Promise<void> {
    try { this.proc.stdin.end() } catch {}
    const code = await this.proc.exited
    if (code !== 0) throw new Error(`ffmpeg failed (exit ${code}): ${(await this.errText).trim().split('\n').slice(-3).join(' ')}`)
  }
  kill() { try { this.proc.kill() } catch {} }
}

/**
 * Render with the chosen encoder; if the GPU encoder fails, draw it again with libx264. `draw` gets a
 * sink and writes every frame.
 */
export async function encodeFrames(base: Omit<EncodeInput, 'encoder'>, draw: (sink: FrameSink) => Promise<void>): Promise<Encoder> {
  const first = await pickEncoder()
  for (const encoder of first === 'h264_nvenc' ? (['h264_nvenc', 'libx264'] as const) : (['libx264'] as const)) {
    const sink = new FrameSink(encodeArgs({ ...base, encoder }))
    try {
      await draw(sink)
      await sink.finish()
      return encoder
    } catch (e) {
      sink.kill()
      if (encoder === 'libx264') throw e
      console.warn('[create] NVIDIA encoder failed, drawing again with libx264:', (e as Error)?.message ?? e)
    }
  }
  throw new Error('unreachable')
}
