// Unit tests for pure Phase 2 logic. Run: bun scripts/unit.ts
process.env.PHOTOX_DATA_DIR ??= `${process.env.TEMP ?? '/tmp'}/photox-unit`
import sharp from 'sharp'
import yazl from 'yazl'
import { defaultSettings, type TranscodeSettings } from '../src/lib/settings'
import { buildClipArgs, CLIP, clipSize, clipWindow } from '../src/media/clip'
import { buildTranscodeArgs, encodePlans, exceedsOptimalCaps, parseBitrate, rotateFilters, streamFps, targetSize, transcodeReason, type VideoProbe } from '../src/media/video'
import { exifReadable } from '../src/media/metadata'
import { parseFps } from '../src/routes/schemas'
import { metaPatch } from '../src/jobs/imagemeta'
import { SEG_SEC, codecString, renditions, segmentCount } from '../src/media/stream'
import { PLACE_INDEX_VERSION, parseIndex, lookup, unzipEntry } from '../src/media/geocode'
import { retryDue } from '../src/jobs/scheduler'
import { dHash } from '../src/media/process'
import { groupSimilar, hamming } from '../src/media/similar'
import { findTrips, haversineKm, type TripPhoto } from '../src/media/trips'
import { EditsSchema, editedSize, isIdentity } from '../src/media/edits'
import { appleContentId } from '../src/media/makernote'
import { isLivePair, isMotionHalf, isStillHalf, namesAndTimeMatch, sameMoment, stem, type Half } from '../src/media/live'
import { claimAppCode, PKCE, s256 } from '../src/lib/appauth'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}
const S = (o: Partial<TranscodeSettings> = {}): TranscodeSettings => ({ ...defaultSettings.transcode, ...o })
const P = (o: Partial<VideoProbe> & { v?: Partial<NonNullable<VideoProbe['video']>> } = {}): VideoProbe => ({
  format: 'mov,mp4,m4a,3gp,3g2,mj2', durationSec: 10, bitRate: 8e6, audio: { codec: 'aac', channels: 2, bitRate: 128e3 }, ...o,
  video: { codec: 'h264', pixFmt: 'yuv420p', width: 1920, height: 1080, rotation: 0, bitRate: 7e6, fps: 30, ...(o.v ?? {}) },
})
const has = (args: string[], ...seq: string[]) => args.some((_, i) => seq.every((s, j) => args[i + j] === s))
const vfOf = (args: string[]) => args[args.indexOf('-vf') + 1]

// --- transcodeReason
t('h264 1080p mp4 plays as-is', transcodeReason(P(), S()) === null)
t('iPhone HEVC needs transcode', /hevc/.test(transcodeReason(P({ v: { codec: 'hevc' } }), S()) ?? ''))
t('default policy is only when needed', defaultSettings.transcode.policy === 'required')
t('4K is shrunk under optimal', /1080/.test(transcodeReason(P({ v: { width: 3840, height: 2160 } }), S({ policy: 'optimal' })) ?? ''))
t('4K kept under required', transcodeReason(P({ v: { width: 3840, height: 2160 } }), S({ policy: 'required' })) === null)
t('AVI container flagged', /container/.test(transcodeReason(P({ format: 'avi' }), S()) ?? ''))
t('10-bit h264 flagged', /pixel/.test(transcodeReason(P({ v: { pixFmt: 'yuv420p10le' } }), S()) ?? ''))
t('pcm audio flagged', /audio/.test(transcodeReason(P({ audio: { codec: 'pcm_s16le', channels: 2, bitRate: 0 } }), S()) ?? ''))
t('policy all', transcodeReason(P(), S({ policy: 'all' })) !== null)
t('policy disabled', transcodeReason(P({ v: { codec: 'hevc' } }), S({ policy: 'disabled' })) === null)
t('bitrate cap', /bitrate/.test(transcodeReason(P({ bitRate: 40e6 }), S({ policy: 'optimal', maxBitrate: '8M' })) ?? ''))
t('bitrate cap ignored when only needed', transcodeReason(P({ bitRate: 40e6 }), S({ maxBitrate: '8M' })) === null)
t('optimal cap: HEVC alone does not force the stream (the viewer\'s own browser decides)', exceedsOptimalCaps(P({ v: { codec: 'hevc' } }), S({ policy: 'optimal' })) === null)
t('optimal cap: oversized still does', /1080/.test(exceedsOptimalCaps(P({ v: { width: 3840, height: 2160 } }), S({ policy: 'optimal' })) ?? ''))

// --- sizing
t('parseBitrate 8M', parseBitrate('8M') === 8e6)
t('parseBitrate 4000k', parseBitrate('4000k') === 4e6)
t('parseBitrate empty', parseBitrate('') === 0)
t('targetSize 4K->1080', JSON.stringify(targetSize(3840, 2160, '1080')) === '{"width":1920,"height":1080}')
t('targetSize portrait', JSON.stringify(targetSize(2160, 3840, '720')) === '{"width":720,"height":1280}')
t('targetSize never upscales', JSON.stringify(targetSize(640, 480, '1080')) === '{"width":640,"height":480}')
t('targetSize even', targetSize(1001, 563, '480').width % 2 === 0)

// --- VAAPI (Ryzen 5 3400G)
const base = { input: 'in.mov', output: 'out.mp4' }
const vaGpu = buildTranscodeArgs({ ...base, probe: P({ v: { codec: 'hevc', width: 3840, height: 2160 } }), settings: S({ accel: 'vaapi' }), accel: 'vaapi', hwDecode: true })
t('vaapi init device', has(vaGpu, '-init_hw_device', 'vaapi=va:/dev/dri/renderD128'))
t('vaapi hw decode flags', has(vaGpu, '-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi'))
t('vaapi scale on GPU', vfOf(vaGpu) === 'scale_vaapi=w=1920:h=1080:format=nv12', vfOf(vaGpu))
t('vaapi encoder h264_vaapi', has(vaGpu, '-c:v', 'h264_vaapi'))
t('vaapi CQP quality', has(vaGpu, '-rc_mode', 'CQP', '-qp', '23'))
t('hwaccel before -i', vaGpu.indexOf('-hwaccel') < vaGpu.indexOf('-i'))
t('aac copied', has(vaGpu, '-c:a', 'copy'))
t('faststart + avc1', has(vaGpu, '-movflags', '+faststart') && has(vaGpu, '-tag:v', 'avc1'))
const vaRot = buildTranscodeArgs({ ...base, probe: P({ v: { codec: 'hevc', width: 3840, height: 2160, rotation: 90 } }), settings: S({ accel: 'vaapi' }), accel: 'vaapi', hwDecode: true })
t('rotated video decodes on CPU then hwupload', !vaRot.includes('-hwaccel') && /format=nv12,hwupload$/.test(vfOf(vaRot)), vfOf(vaRot))
t('rotated output is portrait', /scale=1080:1920/.test(vfOf(vaRot)), vfOf(vaRot))
const vaHdr = buildTranscodeArgs({ ...base, probe: P({ v: { codec: 'hevc', pixFmt: 'yuv420p10le', transfer: 'arib-std-b67' } }), settings: S({ accel: 'vaapi' }), accel: 'vaapi', hwDecode: true })
t('HDR tonemapped with zscale', /tonemap=tonemap=hable/.test(vfOf(vaHdr)) && !vaHdr.includes('-hwaccel'))
const vaHdr4k = buildTranscodeArgs({ ...base, probe: P({ v: { codec: 'hevc', width: 3840, height: 2160, pixFmt: 'yuv420p10le', transfer: 'arib-std-b67' } }), settings: S({ accel: 'vaapi' }), accel: 'vaapi', hwDecode: true })
t('HDR: scale before tonemap', /^scale=1920:1080.*tonemap=/.test(vfOf(vaHdr4k)), vfOf(vaHdr4k))
const vaHevc = buildTranscodeArgs({ ...base, probe: P(), settings: S({ accel: 'vaapi', videoCodec: 'hevc', maxBitrate: '6M', device: '/dev/dri/renderD129' }), accel: 'vaapi', hwDecode: false })
t('vaapi hevc + hvc1', has(vaHevc, '-c:v', 'hevc_vaapi') && has(vaHevc, '-tag:v', 'hvc1'))
t('vaapi VBR when capped', has(vaHevc, '-rc_mode', 'VBR'))
t('custom render node', has(vaHevc, '-init_hw_device', 'vaapi=va:/dev/dri/renderD129'))

// --- other backends
const nv = buildTranscodeArgs({ ...base, probe: P({ v: { width: 3840, height: 2160 } }), settings: S({ accel: 'nvenc', device: '0' }), accel: 'nvenc', hwDecode: true })
t('nvenc cuda decode + scale_cuda', has(nv, '-hwaccel', 'cuda') && vfOf(nv).startsWith('scale_cuda') && has(nv, '-c:v', 'h264_nvenc'))
const qsv = buildTranscodeArgs({ ...base, probe: P(), settings: S({ accel: 'qsv' }), accel: 'qsv', hwDecode: true })
t('qsv derived from vaapi', has(qsv, '-init_hw_device', 'qsv=hw@va') && has(qsv, '-c:v', 'h264_qsv'))
const sw = buildTranscodeArgs({ ...base, probe: P({ audio: { codec: 'pcm_s16le', channels: 2, bitRate: 0 } }), settings: S({ threads: 4 }), accel: 'none', hwDecode: false })
t('software libx264 crf', has(sw, '-c:v', 'libx264') && has(sw, '-crf', '23') && has(sw, '-threads', '4'))
t('pcm -> aac', has(sw, '-c:a', 'aac', '-b:a', '128k'))

// --- plans
const plans = encodePlans({ ...base, probe: P(), settings: S({ accel: 'vaapi' }) })
t('plans: GPU, hybrid, CPU', plans.map((p) => p.label).join(' | ') === 'vaapi (GPU decode + encode) | vaapi (CPU decode, GPU encode) | software (CPU)', plans.map((p) => p.label))
t('plans: no fallback', encodePlans({ ...base, probe: P(), settings: S({ accel: 'vaapi', fallbackToSoftware: false }) }).every((p) => p.accel === 'vaapi'))
t('plans: software only', encodePlans({ ...base, probe: P(), settings: S() }).length === 1)

// --- convert while watching (HLS)
const st = (startSeg: number, height = 720) => ({ dir: 'seg', height, bitrate: 3_000_000, startSeg, segSec: SEG_SEC })
const hls0 = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: P({ v: { codec: 'hevc', width: 3840, height: 2160 } }), settings: S({ accel: 'nvenc', videoCodec: 'hevc' }), accel: 'nvenc', hwDecode: true, stream: st(0) })
t('hls: muxer + segment length', has(hls0, '-f', 'hls') && has(hls0, '-hls_time', String(SEG_SEC)))
t('hls: always h264 even if settings say hevc', has(hls0, '-c:v', 'h264_nvenc') && !hls0.includes('hevc_nvenc'))
t('hls: no seek at the start', !hls0.includes('-ss') && has(hls0, '-start_number', '0') && has(hls0, '-output_ts_offset', '0.000'))
t('hls: rendition height', /scale_cuda=w=1280:h=720/.test(vfOf(hls0)), vfOf(hls0))
t('hls: capped bitrate', has(hls0, '-maxrate', '3000000'))
t('hls: forced keyframes', has(hls0, '-force_key_frames', `expr:gte(t,n_forced*${SEG_SEC})`) && has(hls0, '-g', String(30 * SEG_SEC)))
t('hls: audio re-encoded', has(hls0, '-c:a', 'aac'))
t('hls: no mp4 flags', !hls0.includes('-movflags') && !hls0.includes('-progress'))
const hls5 = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: P(), settings: S(), accel: 'none', hwDecode: false, stream: st(5) })
t('hls: seek before input', has(hls5, '-ss', (5 * SEG_SEC).toFixed(3)) && hls5.indexOf('-ss') < hls5.indexOf('-i'))
t('hls: numbering + timestamps continue', has(hls5, '-start_number', '5') && has(hls5, '-output_ts_offset', (5 * SEG_SEC).toFixed(3)))
t('hls: software encoder', has(hls5, '-c:v', 'libx264') && has(hls5, '-forced-idr', '1'))
t('segmentCount 10s', segmentCount(P()) === Math.ceil(10 / SEG_SEC))
t('segmentCount exact multiple', segmentCount(P({ durationSec: SEG_SEC * 3 })) === 3)
t('segmentCount never 0', segmentCount(P({ durationSec: 0 })) === 1)
const r4k = renditions(P({ v: { width: 3840, height: 2160 } }), S({ resolution: '1080' }))
t('renditions: top = target, then lower', r4k.map((x) => x.id).join() === '1080,720,480,360', r4k.map((x) => x.id))
t('renditions: bitrate falls with size', r4k.every((x, i) => i === 0 || x.bitrate < r4k[i - 1]!.bitrate))
const rSmall = renditions(P({ v: { width: 854, height: 480 } }), S({ resolution: '1080' }))
t('renditions: never upscaled', rSmall[0]?.id === '480' && rSmall.every((x) => Number(x.id) <= 480), rSmall.map((x) => x.id))
const rPortrait = renditions(P({ v: { width: 1080, height: 1920 } }), S({ resolution: '720' }))
t('renditions: portrait keeps orientation', rPortrait[0]?.width === 720 && rPortrait[0]?.height === 1280, rPortrait[0])
t('codecString h264 high', /^avc1\.6400/.test(codecString(P()) ?? ''), codecString(P()))
t('codecString hevc', /^hvc1\./.test(codecString(P({ v: { codec: 'hevc' } })) ?? ''))
t('codecString: unmapped audio codec still gives the video part', codecString(P({ v: { codec: 'hevc' }, audio: { codec: 'alac', channels: 2, bitRate: 0 } })) === 'hvc1.1.6.L153.B0')

// --- iPhone 4K 120 fps HDR (the clip that maxed out the CPU)
t('streamFps: 120 -> 60 at 1080p', streamFps(P({ v: { fps: 120 } }), 1080, false) === 60)
t('streamFps: 120 -> 30 below 1080p', streamFps(P({ v: { fps: 120 } }), 720, false) === 30)
t('streamFps: HDR -> 30', streamFps(P({ v: { fps: 120 } }), 2160, true) === 30)
t('streamFps: 30 untouched', streamFps(P({ v: { fps: 30 } }), 1080, true) === 30)
t('streamFps: odd rate under the cap untouched', streamFps(P({ v: { fps: 28.39 } }), 720, false) === 28.39)
t('rotateFilters', rotateFilters(90)[0] === 'transpose=clock' && rotateFilters(270)[0] === 'transpose=cclock' && rotateFilters(180).join() === 'hflip,vflip' && !rotateFilters(0).length)
const iphone = P({ v: { codec: 'hevc', pixFmt: 'yuv420p10le', transfer: 'arib-std-b67', width: 3840, height: 2160, rotation: 90, fps: 120 } })
const ip = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: iphone, settings: S({ accel: 'nvenc' }), accel: 'nvenc', hwDecode: true, stream: st(0, 1080) })
t('iphone hdr: GPU decode on nvidia', has(ip, '-hwaccel', 'cuda') && ip.includes('-noautorotate') && ip.indexOf('-noautorotate') < ip.indexOf('-i'))
t('iphone hdr: fps first, GPU scale in source layout, CPU turn + tonemap on the small picture',
  /^fps=30,scale_cuda=w=1920:h=1080,hwdownload,format=p010le,format=yuv420p10le,transpose=clock,zscale=t=linear.*tonemap=tonemap=hable.*,format=yuv420p$/.test(vfOf(ip)), vfOf(ip))
t('iphone hdr: keyframe interval follows the capped rate', has(ip, '-g', String(30 * SEG_SEC)))
t('iphone hdr: tagged bt709', has(ip, '-color_trc', 'bt709'))
const ipSdr = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: P({ v: { codec: 'hevc', width: 3840, height: 2160, rotation: 270, fps: 60 } }), settings: S({ accel: 'nvenc' }), accel: 'nvenc', hwDecode: true, stream: st(0, 720) })
t('rotated sdr on nvidia: nv12 download, no tonemap', vfOf(ipSdr) === 'fps=30,scale_cuda=w=1280:h=720,hwdownload,format=nv12,transpose=cclock,format=yuv420p', vfOf(ipSdr))
const ipFile = buildTranscodeArgs({ input: 'in.mov', output: 'out.mp4', probe: iphone, settings: S({ accel: 'nvenc' }), accel: 'nvenc', hwDecode: true })
t('file output (not a stream) still decodes rotated/HDR on the CPU', !ipFile.includes('-hwaccel') && !ipFile.includes('-noautorotate') && !vfOf(ipFile).startsWith('fps='))
const nvPlain = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: P({ v: { width: 3840, height: 2160, fps: 120 } }), settings: S({ accel: 'nvenc' }), accel: 'nvenc', hwDecode: true, stream: st(0, 1080) })
t('upright sdr on nvidia: fps cap then scale_cuda', vfOf(nvPlain) === 'fps=60,scale_cuda=w=1920:h=1080:format=yuv420p', vfOf(nvPlain))
const va120 = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: P({ v: { width: 3840, height: 2160, fps: 120 } }), settings: S({ accel: 'vaapi' }), accel: 'vaapi', hwDecode: true, stream: st(0, 1080) })
t('vaapi stream: fps cap before scale_vaapi', vfOf(va120).startsWith('fps=60,scale_vaapi='), vfOf(va120))
const cpuHdr = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: iphone, settings: S(), accel: 'none', hwDecode: false, stream: st(0, 720) })
t('software stream: fps cap first', vfOf(cpuHdr).startsWith('fps=30,scale='), vfOf(cpuHdr))
const nv30 = buildTranscodeArgs({ input: 'in.mov', output: 'seg/index.m3u8', probe: P(), settings: S({ accel: 'nvenc' }), accel: 'nvenc', hwDecode: true, stream: st(0, 720) })
t('no fps filter when the source is slow enough', !vfOf(nv30).includes('fps='), vfOf(nv30))
const vaRotPlans = encodePlans({ input: 'in.mov', output: 'seg/index.m3u8', probe: iphone, settings: S({ accel: 'vaapi' }), stream: st(0, 720) })
t('plan label says CPU decode when the GPU cannot decode it', vaRotPlans[0]!.label === 'vaapi (CPU decode, GPU encode)', vaRotPlans.map((p) => p.label))
const nvPlans = encodePlans({ input: 'in.mov', output: 'seg/index.m3u8', probe: iphone, settings: S({ accel: 'nvenc' }), stream: st(0, 720) })
t('nvidia iphone plans: GPU decode first, CPU decode as fallback', nvPlans[0]!.label === 'nvenc (GPU decode + encode)' && nvPlans[1]!.label === 'nvenc (CPU decode, GPU encode)', nvPlans.map((p) => p.label))

// --- similarity
t('hamming 0', hamming(0xffffffff, 0, 0xffffffff, 0) === 0)
t('hamming 64', hamming(0xffffffff, 0xffffffff, 0, 0) === 64)
const groups = groupSimilar(['ffff0000ffff0000', 'ffff0000ffff0001', 'ffff0000ffff0003', '0123456789abcdef', '0123456789abcdee', 'deadbeefdeadbeef'], 5)
t('groupSimilar', JSON.stringify(groups.map((g) => g.sort()).sort()) === '[[0,1,2],[3,4]]', groups)
// Random hashes: brute force must match the bucketed version.
const rnd = Array.from({ length: 400 }, () => Array.from({ length: 16 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join(''))
for (let i = 0; i < 100; i++) { const h = rnd[i]!; const bit = Math.floor(Math.random() * 16); rnd.push(h.slice(0, bit) + ((parseInt(h[bit]!, 16) ^ 1).toString(16)) + h.slice(bit + 1)) }
const bf = new Set<string>()
for (let i = 0; i < rnd.length; i++) for (let j = i + 1; j < rnd.length; j++) {
  const d = hamming(parseInt(rnd[i]!.slice(0, 8), 16), parseInt(rnd[i]!.slice(8), 16), parseInt(rnd[j]!.slice(0, 8), 16), parseInt(rnd[j]!.slice(8), 16))
  if (d <= 6) { bf.add(`${i}`); bf.add(`${j}`) }
}
const gs = new Set(groupSimilar(rnd, 6).flat().map(String))
t('bucketed grouping finds every close pair', [...bf].every((x) => gs.has(x)), { brute: bf.size, bucketed: gs.size })

// --- dHash
const grad = (w: number, h: number, flip = false) => {
  const buf = Buffer.alloc(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = Math.round(((flip ? w - x : x) / w) * 200 + Math.sin(y / 9) * 40 + 20)
    buf.fill(v, (y * w + x) * 3, (y * w + x) * 3 + 3)
  }
  return sharp(buf, { raw: { width: w, height: h, channels: 3 } })
}
const h1 = await dHash(grad(800, 600))
const h2 = await dHash(sharp(await grad(800, 600).jpeg({ quality: 40 }).toBuffer()).resize(320))
const h3 = await dHash(grad(800, 600, true))
const dist = (a: string, b: string) => hamming(parseInt(a.slice(0, 8), 16), parseInt(a.slice(8), 16), parseInt(b.slice(0, 8), 16), parseInt(b.slice(8), 16))
t('dHash is 16 hex', /^[0-9a-f]{16}$/.test(h1), h1)
t('dHash resized+recompressed copy is close', dist(h1, h2) <= 5, dist(h1, h2))
t('dHash mirrored image is far', dist(h1, h3) > 20, dist(h1, h3))

// --- geocoding
const cities = [
  ['5506956', 'Las Vegas', 'Las Vegas', '', '36.17497', '-115.13722', 'P', 'PPLA2', 'US', '', 'NV'],
  ['5511077', 'Reno', 'Reno', '', '39.52963', '-119.8138', 'P', 'PPLA2', 'US', '', 'NV'],
  ['1275004', 'Kolkata', 'Kolkata', '', '22.56263', '88.36304', 'P', 'PPLA', 'IN', '', '28'],
  ['2643743', 'London', 'London', '', '51.50853', '-0.12574', 'P', 'PPLC', 'GB', '', 'ENG'],
].map((r) => r.join('\t')).join('\n')
const ix = parseIndex('cities1000', cities, 'US.NV\tNevada\tNevada\t5509151\nIN.28\tWest Bengal\tWest Bengal\t1252881', '#ISO\nUS\tUSA\t840\tUS\tUnited States\nIN\tIND\t356\tIN\tIndia\nGB\tGBR\t826\tUK\tUnited Kingdom')
const reno = lookup(ix, 39.5, -119.78)
t('lookup Reno', reno?.city === 'Reno' && reno.state === 'Nevada' && reno.country === 'United States', reno)
t('lookup Kolkata', lookup(ix, 22.6, 88.4)?.state === 'West Bengal')
t('lookup crosses 0 longitude', lookup(ix, 51.5, 0.05)?.city === 'London')
t('lookup open ocean = null', lookup(ix, 30, -40) === null)
t('the index carries its parse version', ix.version === PLACE_INDEX_VERSION, ix.version)

// Feature codes: a downtown photo must get the city, not the neighbourhood it stands in.
const pt = parseIndex('cities1000', [
  ['2267057', 'Lisbon', 'Lisbon', '', '38.71667', '-9.13333', 'P', 'PPLC', 'PT', '', '14'],
  ['8014204', 'Intendente', 'Intendente', '', '38.72', '-9.14', 'P', 'PPLX', 'PT', '', '14'],
  ['2735943', 'Porto', 'Porto', '', '41.14961', '-8.61099', 'P', 'PPLA', 'PT', '', '13'],
  ['9999001', 'Castro Velho', 'Castro Velho', '', '41.1497', '-8.611', 'P', 'PPLH', 'PT', '', '13'],
  ['9999002', 'Quinta Nova', 'Quinta Nova', '', '41.1498', '-8.6111', 'P', 'PPLQ', 'PT', '', '13'],
  ['9999003', 'Sao Paulo', 'Sao Paulo', '', '41.1499', '-8.6112', 'P', 'PPLR', 'PT', '', '13'],
  ['9999004', 'Casal da Serra', 'Casal da Serra', '', '39.5', '-8.0', 'P', 'PPLF', 'PT', '', '14'],
].map((r) => r.join('\t')).join('\n'), '', '#ISO\nPT\tPRT\t620\tPT\tPortugal')
const downtown = lookup(pt, 38.72, -9.14)
t('a nearer city section loses to the city', downtown?.city === 'Lisbon' && downtown.country === 'Portugal', downtown)
t('sections are not indexed at all', !pt.names.includes('Intendente'))
t('historical, abandoned and religious places are dropped', !['Castro Velho', 'Quinta Nova', 'Sao Paulo'].some((n) => pt.names.includes(n)), pt.names)
t('towns, seats and farm villages are kept', ['Lisbon', 'Porto', 'Casal da Serra'].every((n) => pt.names.includes(n)), pt.names)
t('a photo in a dropped place still gets the real city', lookup(pt, 41.1498, -8.6111)?.city === 'Porto')

// Population: GeoNames tags many neighbourhoods as plain towns, so the nearest name alone is too fine-grained.
const pop = parseIndex('cities1000', [
  ['1', 'Lisbon', 'Lisbon', '', '38.72509', '-9.1498', 'P', 'PPLC', 'PT', '', '14', '', '', '', '517802'],
  ['2', 'Graça', 'Graca', '', '38.71758', '-9.12949', 'P', 'PPL', 'PT', '', '14', '', '', '', '13956'],
  ['3', 'Sintra', 'Sintra', '', '38.79847', '-9.38803', 'P', 'PPLA3', 'PT', '', '14', '', '', '', '26568'],
].map((r) => r.join('\t')).join('\n'), '', '#ISO\nPT\tPRT\t620\tPT\tPortugal')
t('a nearer neighbourhood loses to the city it sits in', lookup(pop, 38.72, -9.14)?.city === 'Lisbon', lookup(pop, 38.72, -9.14))
t('a town of its own keeps its name', lookup(pop, 38.7985, -9.388)?.city === 'Sintra', lookup(pop, 38.7985, -9.388))
t('the distance is to the place that was picked', Math.round(lookup(pop, 38.72, -9.14)!.distanceKm) === 1, lookup(pop, 38.72, -9.14)?.distanceKm)

// Region codes: a city district is swallowed by its city, a neighbouring town of its own is not.
const row = (id: string, name: string, code: string, la: string, lo: string, cc: string, a1: string, a2: string, popn: string) =>
  [id, name, name, '', la, lo, 'P', code, cc, '', a1, a2, '', '', popn].join('\t')
const merge = parseIndex('cities1000', [
  row('1', 'Lisbon', 'PPLC', '38.72509', '-9.1498', 'PT', '14', '1106', '517802'),
  row('2', 'Areeiro', 'PPL', '38.741', '-9.138', 'PT', '14', '1106', '21160'),
  row('3', 'Sintra', 'PPLA2', '38.79847', '-9.38803', 'PT', '14', '1111', '26193'),
  row('4', 'Queluz', 'PPL', '38.7566', '-9.2545', 'PT', '14', '1111', '26248'),
  row('5', 'Reno', 'PPLA2', '39.52963', '-119.8138', 'US', 'NV', '031', '255601'),
  row('6', 'Verdi', 'PPL', '39.5177', '-120.1500', 'US', 'NV', '031', '1416'),
  row('7', 'Paris', 'PPLC', '48.85341', '2.3488', 'FR', '11', '75', '2138551'),
  row('8', '1er Arrondissement', 'PPL', '48.8626', '2.3362', 'FR', '11', '75', '16888'),
  row('9', 'Hamlet', 'PPL', '48.8700', '2.3600', 'FR', '11', '', '4000'),
  // Rows exactly as cities1000 has them: wards and arrondissements are cities in their own right.
  row('10', 'Paris 18 Buttes-Montmartre', 'PPL', '48.8925', '2.3444', 'FR', '11', '75', '183127'),
  row('11', 'Saint-Denis', 'PPLA3', '48.93564', '2.35387', 'FR', '11', '93', '96128'),
  row('12', 'Tokyo', 'PPLC', '35.6895', '139.69171', 'JP', '40', '', '9733276'),
  row('13', 'Nakano', 'PPLA2', '35.70449', '139.66946', 'JP', '40', '1855848', '344880'),
  row('14', 'Yokohama', 'PPLA', '35.43333', '139.65', 'JP', '19', '1848350', '3777491'),
  row('15', 'Kawasaki', 'PPLA2', '35.52056', '139.71722', 'JP', '19', '1859635', '1538262'),
  row('16', 'New York City', 'PPL', '40.71427', '-74.00597', 'US', 'NY', '', '8804190'),
  row('17', 'Brooklyn', 'PPLA2', '40.6501', '-73.94958', 'US', 'NY', '047', '2736074'),
].map((l) => l).join('\n'), '', '#ISO\nPT\tPRT\t620\tPT\tPortugal\nUS\tUSA\t840\tUS\tUnited States\nFR\tFRA\t250\tFR\tFrance\nJP\tJPN\t392\tJP\tJapan')
const at = (la: number, lo: number) => lookup(merge, la, lo)?.city
t('a city parish is reported as the city', at(38.745, -9.135) === 'Lisbon', at(38.745, -9.135))
t('a town in another municipality keeps its name', at(38.7566, -9.2545) === 'Queluz', at(38.7566, -9.2545))
t('a municipality of its own keeps its name', at(38.7985, -9.388) === 'Sintra', at(38.7985, -9.388))
t('a big city is never swallowed', at(39.5, -119.78) === 'Reno', at(39.5, -119.78))
t('a village too far from the city keeps its name', at(39.5177, -120.15) === 'Verdi', at(39.5177, -120.15))
t('an arrondissement is reported as Paris', at(48.8626, 2.3362) === 'Paris', at(48.8626, 2.3362))
t('a missing admin2 falls back to admin1', at(48.87, 2.36) === 'Paris', at(48.87, 2.36))
t('the distance follows the city that was reported', Math.round(lookup(merge, 38.741, -9.138)!.distanceKm) === 2, lookup(merge, 38.741, -9.138)?.distanceKm)
// A ward of a capital is itself a city: only its size relative to the seat can tell it apart.
t('a ward of the capital is reported as the capital', at(35.70449, 139.66946) === 'Tokyo', at(35.70449, 139.66946))
t('the capital itself is untouched', at(35.6895, 139.69171) === 'Tokyo', at(35.6895, 139.69171))
t('a city 12 km away in another prefecture stays itself', at(35.52056, 139.71722) === 'Kawasaki', at(35.52056, 139.71722))
t('the seat of that other prefecture stays itself', at(35.43333, 139.65) === 'Yokohama', at(35.43333, 139.65))
t('a numbered arrondissement is reported as the city', at(48.8925, 2.3444) === 'Paris', at(48.8925, 2.3444))
t('a commune in another department stays itself', at(48.93564, 2.35387) === 'Saint-Denis', at(48.93564, 2.35387))
t('a borough too big beside its city keeps its name', at(40.6501, -73.94958) === 'Brooklyn', at(40.6501, -73.94958))
t('the largest PPLA2 of a region counts as its seat', merge.big[merge.names.indexOf('Reno')] === 1, merge.code[merge.names.indexOf('Reno')])

// --- scheduler back-off for the once-off place-name jobs
const boot = Date.now()
t('a once-off job is due on a fresh boot', retryDue(0, boot))
t('it is not retried on the next tick', !retryDue(boot, boot + 60_000))
t('it is retried an hour later', retryDue(boot, boot + 3600_001))
t('the interval is configurable', retryDue(0, 61_000, 60_000) && !retryDue(0, 59_000, 60_000))

// --- unzip
const zf = new yazl.ZipFile()
zf.addBuffer(Buffer.from('a.txt contents'), 'a.txt', { compress: false })
zf.addBuffer(Buffer.from(cities.repeat(20)), 'cities1000.txt', { compress: true })
zf.end()
const chunks: Buffer[] = []
for await (const ch of zf.outputStream as any) chunks.push(ch)
const zip = Buffer.concat(chunks)
t('unzip stored entry', unzipEntry(zip, 'a.txt')?.toString() === 'a.txt contents')
t('unzip deflated entry', unzipEntry(zip, 'cities1000.txt')?.toString() === cities.repeat(20))
t('unzip missing entry', unzipEntry(zip, 'nope.txt') === null)

// --- trips (Phase 4)
let pid = 0
const ph = (day: string, lat: number, lon: number, city: string | null = null, country: string | null = null, hour = 12): TripPhoto =>
  ({ id: `p${pid++}`, takenAt: `${day} ${String(hour).padStart(2, '0')}:00:00`, lat, lon, city, country, isFavorite: false })
const atHome = (day: string, h = 12) => ph(day, 39.53, -119.81, 'Reno', 'United States', h)
const paris = (day: string, h = 12) => ph(day, 48.86, 2.35, 'Paris', 'France', h)
t('haversine Reno-Paris about 8,660 km', Math.abs(haversineKm(39.53, -119.81, 48.86, 2.35) - 8665) < 30, haversineKm(39.53, -119.81, 48.86, 2.35))
const tripLib = [atHome('2021-01-01'), atHome('2021-01-05'), atHome('2021-02-01'), atHome('2021-03-01'),
  paris('2021-06-10', 9), paris('2021-06-10', 12), paris('2021-06-10', 15), paris('2021-06-11', 9), paris('2021-06-11', 12), paris('2021-06-12', 9),
  atHome('2021-07-01')]
const ft = findTrips(tripLib)
t('home is the place with the most days', ft.home !== null && Math.abs(ft.home.lat - 39.53) < 0.01 && ft.home.place === 'Reno', ft.home)
t('one trip, 3 days, 6 photos', ft.trips.length === 1 && ft.trips[0].days === 3 && ft.trips[0].count === 6 && ft.trips[0].startDate === '2021-06-10' && ft.trips[0].endDate === '2021-06-12', ft.trips)
t('trip title names the place and month', ft.trips[0]?.title === 'Trip to Paris, Jun 2021', ft.trips[0]?.title)
t('trip distance from home', (ft.trips[0]?.distanceKm ?? 0) > 8000, ft.trips[0]?.distanceKm)
t('too few photos is not a trip', findTrips([...tripLib.slice(0, 4), ...tripLib.slice(4, 8), tripLib[10]]).trips.length === 0)
t('nearby outings are not trips', findTrips(tripLib.map((p) => p.city === 'Paris' ? { ...p, lat: 39.6, lon: -119.7 } : p)).trips.length === 0)
const twoTrips = findTrips([...tripLib.slice(0, 4), atHome('2021-04-01'), atHome('2021-04-02'), atHome('2021-05-01'), ...tripLib.slice(4, 7).map((p) => ({ ...p, takenAt: p.takenAt.replace('06-10', '06-01') })),
  ...tripLib.slice(4, 7).map((p) => ({ ...p, takenAt: p.takenAt.replace('06-10', '06-02') })), ...tripLib.slice(4, 10), atHome('2021-07-01')])
t('a long gap splits two trips', twoTrips.trips.length === 2, twoTrips.trips.map((x) => x.key))
t('newest trip first', twoTrips.trips[0]?.startDate === '2021-06-10', twoTrips.trips.map((x) => x.startDate))
t('fewer than 5 located photos: no home', findTrips(tripLib.slice(0, 3)).home === null)

// --- edits (Phase 4)
const E = (o: object) => EditsSchema.parse(o)
t('empty edits are identity', isIdentity(E({})))
t('a filter is not identity', !isIdentity(E({ filter: 'mono' })))
t('rotate 90 swaps size', JSON.stringify(editedSize(4000, 3000, E({ rotate: 90 }))) === '{"width":3000,"height":4000}')
t('rotate 180 keeps size', JSON.stringify(editedSize(4000, 3000, E({ rotate: 180 }))) === '{"width":4000,"height":3000}')
t('crop after rotate', JSON.stringify(editedSize(4000, 3000, E({ rotate: 270, crop: { x: 0, y: 0, w: 0.5, h: 0.25 } }))) === '{"width":1500,"height":1000}')
t('no edits: size unchanged', JSON.stringify(editedSize(4000, 3000, null)) === '{"width":4000,"height":3000}')
t('unknown size stays unknown', editedSize(null, null, E({ rotate: 90 })).width === null)
t('odd rotation rejected', !EditsSchema.safeParse({ rotate: 45 }).success)
t('out-of-range crop rejected', !EditsSchema.safeParse({ crop: { x: 0, y: 0, w: 1.5, h: 1 } }).success)

// ---------- App sign-in (PKCE) ----------
// Expected value from Python: base64.urlsafe_b64encode(sha256(verifier)).rstrip('=')
t('PKCE S256 is unpadded base64url of SHA-256', s256('dBjftJeZ4CVP-mJ92K9qpyBz2sT8nGlg9QyxmgnN6s8') === 'ALK123LPhk8uyZTV8nfu9HAdAUJ8Qm2a6hct_dLKRcw')
t('PKCE verifier length and alphabet', PKCE.test('a'.repeat(43)) && !PKCE.test('a'.repeat(42)) && !PKCE.test('a'.repeat(129)) && !PKCE.test('a'.repeat(42) + '+'))
t('app code works once', claimAppCode('j1', 2e9, 1e9) && !claimAppCode('j1', 2e9, 1e9) && claimAppCode('j2', 2e9, 1e9))
t('expired codes are forgotten', claimAppCode('j3', 1000, 900) && claimAppCode('j3', 5000, 2000))


// ---------- Live Photos ----------

/** Synthetic Apple MakerNote: "Apple iOS\0", version, "MM", then a big-endian IFD at offset 14. */
function appleMakerNote(tags: { tag: number; value: string }[], shift = 0): Buffer {
  const head = Buffer.concat([Buffer.from('Apple iOS\0', 'latin1'), Buffer.from([0x00, 0x01]), Buffer.from('MM', 'latin1')])
  const ifd = Buffer.alloc(2 + tags.length * 12 + 4)
  ifd.writeUInt16BE(tags.length, 0)
  const values: Buffer[] = []
  let dataAt = head.length + ifd.length
  tags.forEach((x, i) => {
    const bytes = Buffer.from(x.value + '\0', 'latin1')
    const e = 2 + i * 12
    ifd.writeUInt16BE(x.tag, e)
    ifd.writeUInt16BE(2, e + 2) // ASCII
    ifd.writeUInt32BE(bytes.length, e + 4)
    ifd.writeUInt32BE(dataAt + shift, e + 8)
    values.push(bytes)
    dataAt += bytes.length
  })
  return Buffer.concat([head, ifd, ...values])
}

const CID = '8A9B2C3D-4E5F-4A1B-9C8D-7E6F5A4B3C2D'
const OTHER = '11112222-3333-4444-5555-666677778888'
t('apple maker note content identifier', appleContentId(appleMakerNote([{ tag: 0x0011, value: CID }])) === CID)
t('content identifier, not the image unique id', appleContentId(appleMakerNote([{ tag: 0x0011, value: CID }, { tag: 0x0015, value: OTHER }])) === CID)
t('later entries are found too', appleContentId(appleMakerNote([{ tag: 0x0015, value: OTHER }, { tag: 0x0011, value: CID }])) === CID)
t('lower case is normalised', appleContentId(appleMakerNote([{ tag: 0x0011, value: CID.toLowerCase() }])) === CID)
t('offsets relative to the whole tiff block still resolve', appleContentId(appleMakerNote([{ tag: 0x0011, value: CID }], -12)) === CID)
t('a Uint8Array maker note is accepted', appleContentId(new Uint8Array(appleMakerNote([{ tag: 0x0011, value: CID }]))) === CID)
t('no content identifier tag', appleContentId(appleMakerNote([{ tag: 0x0015, value: OTHER }])) === undefined)
t('not an apple maker note', appleContentId(Buffer.from('Nikon\0\0\0some bytes here', 'latin1')) === undefined)
t('truncated maker note never throws', appleContentId(appleMakerNote([{ tag: 0x0011, value: CID }]).subarray(0, 20)) === undefined)
t('garbage maker note never throws', appleContentId(Buffer.alloc(200, 0xff)) === undefined)
t('missing maker note', appleContentId(undefined) === undefined && appleContentId(null) === undefined && appleContentId('x') === undefined)

const still = (o: Partial<Half> = {}): Half => ({ type: 'image', mimeType: 'image/heic', originalFilename: 'IMG_1234.HEIC', takenAt: '2024-07-14 18:22:05', ...o })
const motion = (o: Partial<Half> = {}): Half => ({ type: 'video', mimeType: 'video/quicktime', originalFilename: 'IMG_1234.MOV', takenAt: '2024-07-14 18:22:06', durationMs: 1500, ...o })

t('stem ignores extension and case', stem('IMG_1234.HEIC') === 'img_1234' && stem('img_1234.mov') === 'img_1234')
t('stem ignores folders', stem('DCIM/100APPLE/IMG_1234.MP4') === 'img_1234')
t('heic and jpeg are stills', isStillHalf(still()) && isStillHalf(still({ mimeType: 'image/jpeg' })))
t('png is not a live still', !isStillHalf(still({ mimeType: 'image/png' })))
t('a short mov is a motion half', isMotionHalf(motion()))
t('takeout mp4 is a motion half', isMotionHalf(motion({ mimeType: 'video/mp4', originalFilename: 'IMG_1234.MP4' })))
t('a long video is not', !isMotionHalf(motion({ durationMs: 30_000 })))
t('unknown duration, small file', isMotionHalf(motion({ durationMs: null, sizeBytes: 3e6 })))
t('unknown duration, big file', !isMotionHalf(motion({ durationMs: null, sizeBytes: 40e6 })))
t('a webm is never a motion half', !isMotionHalf(motion({ mimeType: 'video/webm' })))
t('same name, a second apart', namesAndTimeMatch(still(), motion()))
t('same name, far apart', !namesAndTimeMatch(still(), motion({ takenAt: '2024-07-14 18:25:06' })))
t('different names', !namesAndTimeMatch(still(), motion({ originalFilename: 'IMG_9999.MOV' })))
t('mp4 from takeout matches the heic', namesAndTimeMatch(still(), motion({ originalFilename: 'IMG_1234.mp4' })))
t('name fallback pairs them', isLivePair(still(), motion()))
t('one-sided content id falls back to the name', !isLivePair(still({ originalFilename: 'A.HEIC' }), { ...motion(), livePhotoCid: CID }))
t('equal content ids pair unrelated names', isLivePair({ ...still({ originalFilename: 'A.HEIC' }), livePhotoCid: CID }, { ...motion({ originalFilename: 'B.MOV', takenAt: '2024-07-14 19:00:00' }), livePhotoCid: CID }))
t('different content ids never pair', !isLivePair({ ...still(), livePhotoCid: CID }, { ...motion(), livePhotoCid: OTHER }))
t('a long video is never paired', !isLivePair(still(), motion({ durationMs: 20_000 })))
t('sameMoment: seconds apart', sameMoment('2026-12-29 10:30:25', '2026-12-29 10:30:27'))
t('sameMoment: UTC vs Pacific', sameMoment('2026-12-29 18:30:25', '2026-12-29 10:30:26'))
t('sameMoment: India half hour', sameMoment('2026-12-29 05:00:00', '2026-12-29 10:30:01'))
t('sameMoment: 8h10m is not', !sameMoment('2026-12-29 18:40:25', '2026-12-29 10:30:25'))
t('sameMoment: beyond any zone', !sameMoment('2026-12-30 10:30:25', '2026-12-29 10:30:25'))
t('takeout: still dated in UTC (no EXIF) still pairs by name',
  isLivePair(still({ originalFilename: 'IMG_0759.HEIC', takenAt: '2026-12-29 18:30:25' }), motion({ mimeType: 'video/mp4', originalFilename: 'IMG_0759.MP4', takenAt: '2026-12-29 10:30:25', durationMs: 2870 })))
t('takeout: other photo same hour does not pair', !isLivePair(still({ originalFilename: 'IMG_0760.HEIC', takenAt: '2026-12-29 18:30:27' }), motion({ originalFilename: 'IMG_0759.MP4', takenAt: '2026-12-29 10:30:25' })))

// --- HEIC from iOS 18+ (ftyp longer than exifr accepts)
const ftyp = (brands: string[]) => {
  const b = Buffer.alloc(16 + brands.length * 4)
  b.writeUInt32BE(b.length, 0); b.write('ftyp', 4, 'latin1'); b.write('heic', 8, 'latin1')
  brands.forEach((x, i) => b.write(x, 16 + i * 4, 'latin1'))
  return b
}
const ios = Buffer.concat([ftyp(['mif1', 'MiHB', 'MiHA', 'heix', 'MiHE', 'MiPr', 'heic', 'miaf', 'tmap']), Buffer.from('\0\0\0\x10metaXXXXXXXX', 'latin1')])
const fixed = exifReadable(ios)
t('long ftyp: shortened to 20 bytes naming heic', fixed.readUInt32BE(0) === 20 && fixed.toString('latin1', 4, 12) === 'ftypheic' && fixed.toString('latin1', 16, 20) === 'heic')
t('long ftyp: rest becomes a free box, every later offset unchanged',
  fixed.readUInt32BE(20) === 52 - 20 && fixed.toString('latin1', 24, 28) === 'free' && fixed.length === ios.length && fixed.subarray(52).equals(ios.subarray(52)))
t('long ftyp: input left alone', ios.readUInt32BE(0) === 52)
const short = Buffer.concat([ftyp(['mif1', 'heic']), Buffer.alloc(16)])
t('short ftyp untouched', exifReadable(short) === short)
t('jpeg untouched', exifReadable(Buffer.from([0xff, 0xd8, 0xff, 0xe1, ...Array(40).fill(0)])).readUInt16BE(0) === 0xffd8)
const mp = metaPatch({ width: 4032, height: 3024, latitude: 1, livePhotoCid: null, cameraMake: null },
  { takenAt: '2026-12-29 10:30:25', tzOffsetMin: -480, cameraMake: 'Apple', cameraModel: 'iPhone 16 Pro', fNumber: 1.78, latitude: 39.5, longitude: -119.7, contentId: CID, exif: { Make: 'Apple' } })
t('meta refresh: EXIF date and camera filled in', mp.takenAt === '2026-12-29 10:30:25' && mp.tzOffsetMin === -480 && mp.cameraModel === 'iPhone 16 Pro' && mp.fNumber === 1.78)
t('meta refresh: place set by hand (or by the sidecar) kept', mp.latitude === undefined)
t('meta refresh: Live Photo id stored', mp.livePhotoCid === CID)
t('meta refresh: nothing found still marks it read', JSON.stringify(metaPatch({ width: 1, height: 1, latitude: null, livePhotoCid: null, cameraMake: 'X' }, {})) === '{"exif":{}}')
t('fps: ffprobe fractions', parseFps('120/1') === 120 && parseFps('30000/1001') === 29.97 && parseFps(59.94) === 59.94)
t('fps: junk is unknown', parseFps('0/0') === null && parseFps(undefined) === null && parseFps('abc') === null)

// --- preview clips (v0.9, grid autoplay)
t('clip window: long video skips the first tenth', JSON.stringify(clipWindow(60)) === '{"start":6,"length":3}')
t('clip window: never runs past the end', clipWindow(5).start + clipWindow(5).length <= 5 && clipWindow(5).start === 0.5 && clipWindow(3.5).start === 0)
t('clip window: Live Photo motion plays from the start', JSON.stringify(clipWindow(2.8, true)) === '{"start":0,"length":2.8}')
t('clip window: unknown duration', JSON.stringify(clipWindow(0)) === '{"start":0,"length":3}')
t('clip size: 4K landscape to 320 short side, even', JSON.stringify(clipSize(3840, 2160)) === '{"width":568,"height":320}')
t('clip size: portrait', clipSize(1080, 1920).width === 320 && clipSize(1080, 1920).height % 2 === 0)
t('clip size: never upscales', JSON.stringify(clipSize(240, 180)) === '{"width":240,"height":180}')
const ca = buildClipArgs({ input: 'in.mov', output: 'out.mp4', probe: P({ durationSec: 30, v: { codec: 'hevc', width: 3840, height: 2160, rotation: 90, fps: 60 } }), tonemap: 'hable' })
t('clip: silent, H.264, fast start', has(ca, '-an') && has(ca, '-c:v', 'libx264') && has(ca, '-movflags', '+faststart') && ca.at(-1) === 'out.mp4')
t('clip: seeks before input, 3 s long', ca.indexOf('-ss') < ca.indexOf('-i') && has(ca, '-ss', '3.00') && has(ca, '-t', `${CLIP.seconds}.00`))
t('clip: rotated source scaled to its upright size', /scale=320:568/.test(vfOf(ca)), vfOf(ca))
t('clip: 60 fps dropped to 24', /^fps=24,/.test(vfOf(ca)), vfOf(ca))
t('clip: SDR has no tone map', !/tonemap/.test(vfOf(ca)))
const hdrClip = buildClipArgs({ input: 'in.mov', output: 'out.mp4', probe: P({ v: { transfer: 'arib-std-b67', pixFmt: 'yuv420p10le' } }), tonemap: 'hable' })
t('clip: HLG tone mapped to BT.709', /tonemap=hable/.test(vfOf(hdrClip)) && has(hdrClip, '-color_trc', 'bt709') && /format=yuv420p$/.test(vfOf(hdrClip)))
t('clip: tone map off when disabled', !/tonemap/.test(vfOf(buildClipArgs({ input: 'i', output: 'o', probe: P({ v: { transfer: 'smpte2084' } }), tonemap: 'disabled' }))))
t('clip: url input args go before -i', (() => { const x = buildClipArgs({ input: 'http://x', inputArgs: ['-f', 'mov'], output: 'o', probe: P(), tonemap: 'hable' }); return x.indexOf('-f') < x.indexOf('-i') })())

console.log(`\n${pass} passed, ${failN} failed`)
process.exit(failN ? 1 : 0)
