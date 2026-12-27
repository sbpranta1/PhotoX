// Unit tests for face grouping maths (no models, no database). Run: bun scripts/unit-faces.ts
process.env.PHOTOX_DATA_DIR ??= `${process.env.TEMP ?? '/tmp'}/photox-unit`
import { ALIGNED_SIZE, alignmentFor, applyAffine, FACE_TEMPLATE, invertAffine, similarityTransform, toBgrPlanar, warpAffine, type Affine, type RgbImage } from '../src/media/faces/align'
import { AUTO_ASSIGN, bestMatch, centroid, CLUSTER_LINK, CLUSTER_MIN, clusterFaces, cosine, l2normalise, personSimilarity, SFACE_MATCH } from '../src/media/faces/cluster'
import { decodeYunet, iou, nms, STRIDES } from '../src/media/faces/decode'
import { MIN_FACE_PX, scannable } from '../src/media/faces'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

// --- similarity transform
{
  const rot = (deg: number, s: number, tx: number, ty: number): Affine => {
    const r = (deg * Math.PI) / 180
    return [s * Math.cos(r), -s * Math.sin(r), tx, s * Math.sin(r), s * Math.cos(r), ty]
  }
  const m = rot(23, 1.7, -12, 40)
  const src = FACE_TEMPLATE.map(([x, y]) => applyAffine(invertAffine(m), x, y) as [number, number])
  const got = similarityTransform(src, FACE_TEMPLATE)
  t('exact rotation+scale+shift is recovered', got.every((v, i) => near(v, m[i]!, 1e-6)), got)
  t('the recovered transform lands the landmarks on the template',
    src.every((p, i) => {
      const [x, y] = applyAffine(got, p[0], p[1])
      return near(x, FACE_TEMPLATE[i]![0], 1e-6) && near(y, FACE_TEMPLATE[i]![1], 1e-6)
    }))
  const inv = invertAffine(m)
  const [rx, ry] = applyAffine(inv, ...applyAffine(m, 17, -5))
  t('invertAffine round-trips a point', near(rx, 17, 1e-9) && near(ry, -5, 1e-9))
  t('a degenerate transform is rejected', (() => { try { invertAffine([1, 2, 0, 2, 4, 0]); return false } catch { return true } })())
}
{
  // No shear, ever: a non-similarity point set still comes back as scale+rotation only.
  const m = similarityTransform([[0, 0], [10, 0], [0, 4]], [[0, 0], [20, 0], [0, 30]])
  t('shear is not produced (orthogonal rows)', near(m[0] * m[1] + m[3] * m[4], 0, 1e-9))
  t('uniform scale on both axes', near(Math.hypot(m[0], m[3]), Math.hypot(m[1], m[4]), 1e-9))
  t('identical points give a pure translation', similarityTransform([[5, 5], [5, 5]], [[8, 9], [8, 9]]).join() === [1, 0, 3, 0, 1, 4].join())
  t('too few points is an error', (() => { try { similarityTransform([[0, 0]], [[1, 1]]); return false } catch { return true } })())
}

// --- warp
{
  const w = 64, h = 64
  const img: RgbImage = { data: new Uint8Array(w * h * 3), width: w, height: h }
  // A gradient, so a wrong offset or flip shows up as a changed value rather than the same flat grey.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3
    img.data[i] = x * 4; img.data[i + 1] = y * 4; img.data[i + 2] = 128
  }
  const face = FACE_TEMPLATE.map(([x, y]) => [x * 0.5 + 2, y * 0.5 + 2] as [number, number])
  const m = alignmentFor(face)
  const out = warpAffine(img, m)
  t('warp output is 112x112x3', out.length === ALIGNED_SIZE * ALIGNED_SIZE * 3)
  t('warp keeps the constant channel', out[2] === 128 && out[out.length - 1] === 128)
  const sample = (x: number, y: number) => {
    const o = (y * ALIGNED_SIZE + x) * 3
    return [out[o]!, out[o + 1]!]
  }
  const [lr0] = sample(10, 56), [lr1] = sample(100, 56)
  t('warp keeps the x gradient increasing left to right', lr1 > lr0, [lr0, lr1])
  const [, tb0] = sample(56, 10), [, tb1] = sample(56, 100)
  t('warp keeps the y gradient increasing top to bottom', tb1 > tb0, [tb0, tb1])
  // The aligned face: each landmark should land on its template position (within a pixel of rounding).
  const back = invertAffine(m)
  t('a landmark maps onto its template spot', face.every((p, i) => {
    const [x, y] = applyAffine(m, p[0], p[1])
    return near(x, FACE_TEMPLATE[i]![0], 1e-6) && near(y, FACE_TEMPLATE[i]![1], 1e-6)
  }))
  t('inverse maps the template back onto the face', FACE_TEMPLATE.every((p, i) => {
    const [x, y] = applyAffine(back, p[0], p[1])
    return near(x, face[i]![0], 1e-6) && near(y, face[i]![1], 1e-6)
  }))
  // Off the edge: clamped to the border rather than black, and never out of range.
  const tiny: RgbImage = { data: new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]), width: 2, height: 2 }
  const edge = warpAffine(tiny, [0.02, 0, -5, 0, 0.02, -5], 8)
  t('samples outside the image clamp to the edge', [...edge].every((v) => v >= 10 && v <= 120))
}
{
  const planar = toBgrPlanar(new Uint8Array([1, 2, 3, 4, 5, 6]), 2, 1)
  t('toBgrPlanar swaps to BGR and splits the planes', [...planar].join() === '3,6,2,5,1,4')
}

// --- cosine / thresholds
{
  const v = l2normalise([3, 4])
  t('l2normalise makes a unit vector', near(cosine(v, v), 1, 1e-6))
  t('a zero vector normalises to zeros without dividing by zero', [...l2normalise([0, 0, 0])].every((x) => x === 0))
  t('cosine of a vector with itself is 1', near(cosine(l2normalise([1, 2, 3]), l2normalise([1, 2, 3])), 1, 1e-6))
  t('cosine of opposites is -1', near(cosine(l2normalise([1, 0]), l2normalise([-1, 0])), -1, 1e-6))
  t('cosine of perpendiculars is 0', near(cosine([1, 0], [0, 1]), 0))
  t('our auto-assign threshold is stricter than the published SFace one', AUTO_ASSIGN > SFACE_MATCH)
  t('starting a new person is stricter than joining is generous', CLUSTER_LINK < AUTO_ASSIGN)
}
{
  const unit = (deg: number) => l2normalise([Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)])
  const person = { id: 'ann', faces: [unit(0), unit(10)], centroid: centroid([unit(0), unit(10)]) }
  t('centroid of two close faces sits between them', near(cosine(person.centroid, unit(5)), 1, 1e-6))
  t('a matching face scores high', personSimilarity(unit(3), person) > 0.99)
  t('a stranger scores low', personSimilarity(unit(80), person) < AUTO_ASSIGN)
  // The lower of centroid and best-face: one lucky match to a single odd photo is not enough.
  const odd = { id: 'odd', faces: [unit(0), unit(88)], centroid: centroid([unit(0), unit(88)]) }
  t('both the average and a single face have to agree', personSimilarity(unit(88), odd) < cosine(unit(88), unit(88)))
  t('bestMatch picks the closer person', bestMatch(unit(5), [person, { id: 'bob', faces: [unit(70)], centroid: unit(70) }])?.id === 'ann')
  t('bestMatch gives up when nobody is close', bestMatch(unit(70), [person]) === null)
  t('bestMatch respects a custom threshold', bestMatch(unit(40), [person], 0.1)?.id === 'ann')
  t('an empty person list matches nothing', bestMatch(unit(0), []) === null)
}

// --- clustering
{
  // Angles on the unit circle stand in for descriptors: two faces are neighbours while the angle
  // between them keeps their cosine at or above CLUSTER_LINK (about 62 degrees).
  const unit = (deg: number) => l2normalise([Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)])
  const ann = [0, 8, 16, 24].map(unit)
  const bob = [120, 128, 136].map(unit)
  const stranger = [unit(250)]
  const groups = clusterFaces([...ann, ...bob, ...stranger])
  t('two people come out as two groups', groups.length === 2, groups)
  t('the bigger group comes first', groups[0]!.length === 4 && groups[1]!.length === 3, groups)
  t("Ann's faces are together", groups[0]!.join() === '0,1,2,3', groups)
  t("Bob's faces are together", groups[1]!.join() === '4,5,6', groups)
  t('a lone face is left unassigned rather than forced into a group', !groups.flat().includes(7))
  t('two faces are not enough for a new person', clusterFaces([unit(0), unit(3)]).length === 0)
  t('CLUSTER_MIN is what decides that', clusterFaces([unit(0), unit(3)], CLUSTER_LINK, 2).length === 1)
  t('no faces means no groups', clusterFaces([]).length === 0)
  t('default minimum is three faces', CLUSTER_MIN === 3)
  // A face on the edge of a group joins it but does not spread it: only core points pull neighbours in,
  // which is what stops a run of loose look-alikes from chaining two people together.
  const chain = [unit(0), unit(10), unit(20), unit(75), unit(145)]
  const chained = clusterFaces(chain)
  t('an edge face joins the group it touches', chained.length === 1 && chained[0]!.includes(3), chained)
  t('the group does not spread through that edge face', chained[0]!.includes(4) === false, chained)
}

// --- what gets scanned
{
  const base = { isLocked: false, isLiveMotion: false, deletedAt: null as Date | null, status: 'ready' as const }
  t('a ready photo is scanned', scannable(base))
  t('a locked photo is never scanned', !scannable({ ...base, isLocked: true }))
  t('a trashed photo is not scanned', !scannable({ ...base, deletedAt: new Date() }))
  t('the motion half of a Live Photo is not scanned (the still is)', !scannable({ ...base, isLiveMotion: true }))
  t('a photo still processing is not scanned', !scannable({ ...base, status: 'processing' }))
  t('a failed photo is not scanned', !scannable({ ...base, status: 'failed' }))
  t('tiny faces are skipped', MIN_FACE_PX === 40)
}

console.log(`\n${pass} passed, ${failN} failed`)
if (failN) process.exit(1)
