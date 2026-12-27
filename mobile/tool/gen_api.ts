// Generates the Dart API layer of the PhotoX app from openapi/openapi.json (the server's contract).
//   bun mobile/tool/gen_api.ts            writes mobile/lib/api/models.g.dart and mobile/lib/api/client.g.dart
//   bun mobile/tool/gen_api.ts --check    fails when the generated files are out of date (for CI)
// Plain Dart output (fromJson/toJson by hand), so the app needs no build_runner step.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'

const root = join(import.meta.dir, '..', '..')
const spec = JSON.parse(readFileSync(join(root, 'openapi', 'openapi.json'), 'utf8'))
const outDir = join(root, 'mobile', 'lib', 'api')
const check = process.argv.includes('--check')

type S = Record<string, any>
const schemas: Record<string, S> = spec.components?.schemas ?? {}

// Reserved words cannot be field names; the Object members would be shadowed. Built-in identifiers (type, get, ...) are fine.
const DART_RESERVED = new Set(('assert break case catch class const continue default do else enum extends false final finally for if in is new null rethrow return super switch this throw true try var void while with hashCode runtimeType toString noSuchMethod').split(' '))

const pascal = (s: string) => s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')).replace(/^./, (c) => c.toUpperCase())
const camel = (s: string) => { const p = pascal(s); return p.charAt(0).toLowerCase() + p.slice(1) }
const fieldName = (k: string) => { let n = camel(k); if (/^[0-9]/.test(n)) n = 'n' + n; return DART_RESERVED.has(n) ? n + '_' : n }
const lit = (s: string) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\$/g, '\\$') + "'"
const doc = (s: string | undefined, ind: string) => (s ? s.split('\n').map((l) => `${ind}/// ${l}`.trimEnd()).join('\n') + '\n' : '')

const refName = (r: string) => r.replace('#/components/schemas/', '')
const deref = (s: S): S => (s?.$ref ? schemas[refName(s.$ref)] : s)

function typesOf(s: S): { types: string[]; nullable: boolean } {
  const t = s.type
  const arr: string[] = Array.isArray(t) ? t : t ? [t] : []
  return { types: arr.filter((x) => x !== 'null'), nullable: arr.includes('null') || s.nullable === true }
}

// Nullable directly, through its $ref target (e.g. a component typed ["object","null"]), or via a null alternative.
function isNullable(s: S): boolean {
  if (!s) return true
  if (typesOf(s).nullable) return true
  if (s.$ref) return isNullable(deref(s))
  const alts = s.anyOf ?? s.oneOf
  return Array.isArray(alts) && alts.some((a: S) => isNullable(a))
}

// Flatten allOf into one object schema.
function flatten(s: S): S {
  if (!s.allOf) return s
  const out: S = { type: 'object', properties: {}, required: [] as string[] }
  for (const part of s.allOf) {
    const p = flatten(deref(part))
    Object.assign(out.properties, p.properties ?? {})
    out.required.push(...(p.required ?? []))
  }
  if (s.description) out.description = s.description
  return out
}

// ---------------------------------------------------------------- models
interface Cls { name: string; schema: S }
const classes = new Map<string, Cls>()
const isObject = (s: S) => { const f = flatten(s); return !!f.properties || (typesOf(f).types[0] === 'object' && !f.additionalProperties) }

// A Dart type plus the expressions to read it from JSON and write it back.
interface DT { type: string; from: (e: string) => string; to: (e: string) => string }

function dartType(s: S | undefined, ctx: string): DT {
  if (!s || Object.keys(s).length === 0) return { type: 'Object?', from: (e) => e, to: (e) => e }
  if (s.$ref) {
    const n = refName(s.$ref)
    const target = schemas[n]
    if (target && isObject(target)) { register(n, target); return { type: n, from: (e) => `${n}.fromJson(${e} as Map<String, dynamic>)`, to: (e) => `${e}.toJson()` } }
    return dartType(target, n)
  }
  if (s.allOf) {
    if (s.allOf.length === 1 && !s.properties) return dartType(s.allOf[0], ctx)
    register(ctx, s); return { type: ctx, from: (e) => `${ctx}.fromJson(${e} as Map<String, dynamic>)`, to: (e) => `${e}.toJson()` }
  }
  const alts = s.anyOf ?? s.oneOf
  if (alts) {
    const ts = new Set(alts.map((a: S) => typesOf(deref(a)).types[0]).filter(Boolean))
    if ([...ts].every((t) => t === 'number' || t === 'integer')) return { type: 'num', from: (e) => `(${e} as num)`, to: (e) => e }
    if (ts.size === 1 && ts.has('string')) return { type: 'String', from: (e) => `(${e} as String)`, to: (e) => e }
    return { type: 'Object?', from: (e) => e, to: (e) => e }
  }
  const t = typesOf(s).types[0]
  switch (t) {
    case 'string': return { type: 'String', from: (e) => `(${e} as String)`, to: (e) => e }
    case 'integer': return { type: 'int', from: (e) => `(${e} as num).toInt()`, to: (e) => e }
    case 'number': return { type: 'double', from: (e) => `(${e} as num).toDouble()`, to: (e) => e }
    case 'boolean': return { type: 'bool', from: (e) => `(${e} as bool)`, to: (e) => e }
    case 'array': {
      const it = dartType(s.items, ctx + 'Item')
      return { type: `List<${it.type}>`, from: (e) => `(${e} as List).map((e) => ${it.from('e')}).toList()`, to: (e) => `${e}.map((e) => ${it.to('e')}).toList()` }
    }
    case 'object':
    default: {
      if (s.properties) { register(ctx, s); return { type: ctx, from: (e) => `${ctx}.fromJson(${e} as Map<String, dynamic>)`, to: (e) => `${e}.toJson()` } }
      if (s.additionalProperties && typeof s.additionalProperties === 'object') {
        const v = dartType(s.additionalProperties, ctx + 'Value')
        return { type: `Map<String, ${v.type}>`, from: (e) => `(${e} as Map).map((k, v) => MapEntry(k as String, ${v.from('v')}))`, to: (e) => `${e}.map((k, v) => MapEntry(k, ${v.to('v')}))` }
      }
      return { type: 'Map<String, dynamic>', from: (e) => `(${e} as Map).cast<String, dynamic>()`, to: (e) => e }
    }
  }
}

function register(name: string, s: S) {
  if (classes.has(name)) return
  classes.set(name, { name, schema: flatten(s) })
}

function emitClass(c: Cls): string {
  const s = c.schema
  const req = new Set<string>(s.required ?? [])
  const props = Object.entries<S>(s.properties ?? {})
  const fields = props.map(([k, ps]) => {
    const dt = dartType(ps, c.name + pascal(k))
    const nullable = !req.has(k) || isNullable(ps) || dt.type === 'Object?'
    return { k, f: fieldName(k), dt, nullable, required: req.has(k), ps }
  })
  let o = doc(s.description, '')
  o += `class ${c.name} {\n`
  o += `  const ${c.name}(${fields.length ? '{' + fields.map((x) => `${x.required ? 'required ' : ''}this.${x.f}`).join(', ') + '}' : ''});\n\n`
  for (const x of fields) {
    const enumDoc = x.ps.enum ? `One of: ${x.ps.enum.join(', ')}.` : ''
    o += doc([x.ps.description, enumDoc].filter(Boolean).join(' '), '  ')
    o += `  final ${x.dt.type}${x.nullable && x.dt.type !== 'Object?' ? '?' : ''} ${x.f};\n`
  }
  o += `\n  factory ${c.name}.fromJson(Map<String, dynamic> j) => ${c.name}(\n`
  for (const x of fields) {
    const get = `j[${lit(x.k)}]`
    const read = x.dt.type === 'Object?' ? get : x.nullable ? `${get} == null ? null : ${x.dt.from(get)}` : x.dt.from(get)
    o += `        ${x.f}: ${read},\n`
  }
  o += `      );\n\n`
  o += `  Map<String, dynamic> toJson() => {\n`
  for (const x of fields) {
    const v = x.nullable && x.dt.type !== 'Object?' ? x.dt.to(`${x.f}!`) : x.dt.to(x.f)
    const plain = x.dt.to('e') === 'e'
    if (x.nullable && !x.required) o += plain ? `        ${lit(x.k)}: ?${x.f},\n` : `        if (${x.f} != null) ${lit(x.k)}: ${v},\n`
    else if (x.nullable) o += `        ${lit(x.k)}: ${plain ? x.f : `${x.f} == null ? null : ${v}`},\n`
    else o += `        ${lit(x.k)}: ${v},\n`
  }
  o += `      };\n`
  // copyWith for value-like updates in the UI
  if (fields.length) {
    o += `\n  ${c.name} copyWith({${fields.map((x) => `${x.dt.type}${x.dt.type === 'Object?' ? '' : '?'} ${x.f}`).join(', ')}}) => ${c.name}(\n`
    for (const x of fields) o += `        ${x.f}: ${x.f} ?? this.${x.f},\n`
    o += `      );\n`
  }
  o += `}\n`
  return o
}

// ---------------------------------------------------------------- operations
interface Op { name: string; method: string; path: string; o: S }
const ops: Op[] = []
const used = new Map<string, string>()
const VERB: Record<string, string> = { get: 'get', post: 'post', put: 'put', patch: 'patch', delete: 'delete' }
for (const [p, item] of Object.entries<S>(spec.paths)) {
  for (const [m, o] of Object.entries<S>(item)) {
    if (!VERB[m]) continue
    const ok = Object.keys(o.responses ?? {}).filter((c) => c.startsWith('2'))
    if (!ok.length) continue // redirects (Google sign-in) are opened in a browser, not called
    const segs = p.replace(/^\/api\//, '').split('/')
    let base = ''
    for (const sg of segs) base += sg.startsWith('{') ? 'By' + pascal(sg.slice(1, -1)) : pascal(sg)
    const name = VERB[m] + base
    if (used.has(name)) throw new Error(`operation name clash: ${name} (${used.get(name)} and ${m} ${p})`)
    used.set(name, `${m} ${p}`)
    ops.push({ name, method: m, path: p, o })
  }
}

function emitOp(op: Op): string {
  const { o, name, method } = op
  const params: S[] = o.parameters ?? []
  const pathP = params.filter((x) => x.in === 'path')
  const queryP = params.filter((x) => x.in === 'query')
  const headerP = params.filter((x) => x.in === 'header')
  const rb = o.requestBody?.content ?? {}
  const jsonBody = rb['application/json']?.schema
  const binBody = !!rb['application/octet-stream']
  const okCode = Object.keys(o.responses).find((c) => c.startsWith('2'))!
  const res = o.responses[okCode]?.content ?? {}
  const resJson = res['application/json']?.schema
  const binRes = !resJson
  const P = pascal(name)

  const args: string[] = []
  const named: string[] = []
  for (const x of pathP) args.push(`String ${fieldName(x.name)}`)
  let bodyT: DT | null = null
  if (jsonBody) { bodyT = dartType(jsonBody, P + 'Body'); named.push(`${o.requestBody.required ? 'required ' : ''}${bodyT.type}${o.requestBody.required ? '' : '?'} body`) }
  if (binBody) named.push('required Object data', 'int? length')
  for (const x of [...queryP, ...headerP]) {
    const t = dartType(x.schema, P + pascal(x.name))
    named.push(`${x.required ? 'required ' : ''}${t.type === 'Object?' ? 'String' : t.type}${x.required ? '' : '?'} ${fieldName(x.name)}`)
  }
  const sig = [...args, ...(named.length ? ['{' + named.join(', ') + ', CancelToken? cancelToken}'] : ['{CancelToken? cancelToken}'])].join(', ')
  const pathExpr = "'" + op.path.replace(/\{([^}]+)\}/g, (_, n) => `\${Uri.encodeComponent(${fieldName(n)})}`) + "'"
  const entry = (x: S, val = fieldName(x.name)) => `${lit(x.name)}: ${x.required ? '' : '?'}${val}`
  const q = queryP.length ? `{${queryP.map((x) => entry(x)).join(', ')}}` : null
  const h = headerP.length ? `{${headerP.map((x) => entry(x)).join(', ')}}` : null

  let d = doc([o.summary, o.description].filter(Boolean).join('\n\n') + `\n\n\`${method.toUpperCase()} ${op.path}\``, '  ')
  if (binRes) {
    // Images, video and downloads: the app streams these through its image/video loaders, so expose the URL.
    const qs = queryP.length ? `, queryParameters: {${queryP.map((x) => entry(x)).join(', ')}}` : ''
    const urlSig = [...args, ...(queryP.length ? ['{' + queryP.map((x) => `${x.required ? 'required ' : ''}String${x.required ? '' : '?'} ${fieldName(x.name)}`).join(', ') + '}'] : [])].join(', ')
    return `${d}  Uri ${name}Url(${urlSig}) => _url(${pathExpr}${qs});\n`
  }
  const rt = dartType(resJson, P + 'Response')
  let b = `${d}  Future<${rt.type}> ${name}(${sig}) async {\n`
  b += `    final r = await _dio.request<Object?>(${pathExpr},\n`
  b += `        options: Options(method: ${lit(method.toUpperCase())}${binBody ? `, contentType: 'application/octet-stream', headers: {${headerP.map((x) => entry(x) + ', ').join('')}Headers.contentLengthHeader: ?length}` : h ? `, headers: ${h}` : ''}),\n`
  if (q) b += `        queryParameters: ${q},\n`
  if (bodyT) b += `        data: ${o.requestBody.required ? bodyT.to('body') : `body == null ? null : ${bodyT.to('body!')}`},\n`
  if (binBody) b += `        data: data,\n`
  b += `        cancelToken: cancelToken);\n`
  b += `    return ${rt.type === 'Object?' ? 'r.data' : rt.from('r.data')};\n  }\n`
  return b
}

// Operations first: they register the inline request/response classes.
const opCode = ops.map(emitOp).join('\n')
// Emit every named schema, plus inline classes discovered on the way (loop until stable).
for (const [n, s] of Object.entries(schemas)) if (isObject(s)) register(n, s)
const emitted = new Map<string, string>()
for (let changed = true; changed;) {
  changed = false
  for (const c of [...classes.values()]) if (!emitted.has(c.name)) { emitted.set(c.name, emitClass(c)); changed = true }
}

const header = `// GENERATED by mobile/tool/gen_api.ts from openapi/openapi.json (PhotoX API ${spec.info.version}). Do not edit.\n// ignore_for_file: unnecessary_cast, prefer_null_aware_operators, unused_import, prefer_if_null_operators\n`
const models = header + '\n' + [...emitted.keys()].sort().map((k) => emitted.get(k)).join('\n')
const client = header + `
import 'package:dio/dio.dart';

import 'models.g.dart';

/// Every PhotoX API call. Errors surface as [DioException]; see api_error.dart for the friendly mapping.
class PhotoxApi {
  PhotoxApi(this._dio);
  final Dio _dio;

  /// API version this client was generated from.
  static const specVersion = ${lit(spec.info.version)};

  Uri _url(String path, {Map<String, String>? queryParameters}) {
    final base = Uri.parse(_dio.options.baseUrl);
    return base.replace(path: base.path.replaceAll(RegExp(r'/+$'), '') + path, queryParameters: queryParameters == null || queryParameters.isEmpty ? null : queryParameters);
  }

${opCode}}
`

const files: [string, string][] = [[join(outDir, 'models.g.dart'), models], [join(outDir, 'client.g.dart'), client]]
let stale = false
for (const [f, c] of files) {
  const cur = existsSync(f) ? readFileSync(f, 'utf8') : ''
  if (cur === c) continue
  stale = true
  if (!check) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, c) }
}
if (check && stale) { console.error('generated API files are out of date: run  bun mobile/tool/gen_api.ts'); process.exit(1) }
console.log(`${check ? 'checked' : 'wrote'} ${classes.size} models, ${ops.length} operations`)
