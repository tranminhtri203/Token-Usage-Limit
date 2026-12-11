import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { Limit, Mode } from '../types'

const limits = atom({ plugin: 'han-muc', key: 'limits' } as const, [] as Limit[])
const mode = atom({ plugin: 'han-muc', key: 'mode' } as const, 'full' as Mode)


type Info = { name: string; short: string }
const INFO: Record<string, Info> = {
  five_hour: { name: 'Phiên 5 giờ', short: '5g' },
  seven_day: { name: 'Tuần 7 ngày', short: '7n' },
  spend_limit: { name: 'Chi tiêu', short: '$' },
}
const info = (k: string): Info => INFO[k] ?? { name: k, short: k }

// Nền: toàn cảnh "Tối Sài Gòn" (pixel-chat-themes), ảnh 1384 × 180 cắt từ khung 8800 × 1100 (bỏ bớt sông; bên trái ghép thêm phố lấy từ bên phải và phố lật từ mép trái) cho thành phố nhỏ, nằm thấp, ghép thêm 45 px trời phía trên (bỏ 15 px sông dưới để cảnh hạ xuống); Landmark 81 kéo cao thêm 17 px.
// Phủ kín khung: ảnh cao hơn khung, căn giữa theo chiều dọc, khung cắt phần thừa (overflow hidden).
const BG_RATIO = 1384 / 180
// shortcut: tỉ lệ ô rộng / dòng cao đo trên app desktop (8 px / 19 px); bề mặt khác cỡ ô thì ảnh có thể hở hoặc cắt nhiều hơn.
const CELL = 8 / 19
/**
 * Ô ảnh đúng tỉ lệ ảnh, phủ cả vùng trong viền cam: viền chiếm 1 dòng trên, 1 dòng dưới, 1 cột mỗi bên
 * nhưng chỉ vẽ nét mỏng, nên ảnh lấn ra 1 ô trên, 2 dòng dưới (đáy khung còn dư), 1 cột bên trái.
 * Ảnh canh sát mép trái; khung cắt phần thừa bên phải.
 */
const cover = (cols: number, high: number) => {
  const r = Math.min(255, Math.max(high + 3, Math.ceil(((cols + 2) * CELL) / BG_RATIO)))
  const c = Math.min(255, Math.ceil((r * BG_RATIO) / CELL))
  return { c, r, top: -1 - Math.floor((r - high - 3) / 2), left: -1 }
}
let bgCache: string | undefined
const bgPng = async ($: EngineInterface) =>
  (bgCache ??= (await $.fs.read(`${$.plugin.root}/assets/bg.png`, { as: 'bytes' })).base64)

// Màu cố định (hex) để luôn hiện màu, không phụ thuộc giao diện
const C = { green: '#22c55e', lime: '#a3e635', amber: '#f59e0b', orange: '#f97316', red: '#ef4444', rest: '#4b5563', title: '#d97757', text: '#e5e7eb' }
const tone = (p: number) => (p >= 90 ? C.red : p >= 70 ? C.amber : C.green)
/** Màu ô theo vị trí trên thanh: xanh → vàng → đỏ */
const heat = (pos: number) => (pos < 40 ? C.green : pos < 60 ? C.lime : pos < 75 ? C.amber : pos < 90 ? C.orange : C.red)
/** Màu 10 ô của thanh trên ô nhập: ô đã dùng tô theo vị trí, ô còn lại xám. Dùng >0% là có ít nhất 1 ô. */
const cellColors = (p: number) => {
  const used = Math.ceil(Math.max(0, Math.min(100, p)) / 10)
  return Array.from({ length: 10 }, (_, i) => (i < used ? heat(i * 10 + 5) : C.rest))
}

const left = (iso: string | undefined, now: number) => {
  if (!iso) return ''
  const ms = Date.parse(iso) - now
  if (!(ms > 0)) return 'sắp làm mới'
  const d = Math.floor(ms / 86_400_000)
  const h = Math.floor((ms % 86_400_000) / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return d > 0 ? `${d} ngày ${h} giờ` : h > 0 ? `${h} giờ ${m} phút` : `${m} phút`
}
/** "còn 3 giờ 15 phút" / "sắp làm mới" / "" khi không có giờ làm mới */
const resetText = (iso: string | undefined, now: number) => {
  const r = left(iso, now)
  return r === '' || r === 'sắp làm mới' ? r : `còn ${r}`
}

/** Icon: còn nhiều (đã dùng dưới 70%) → 🔋, còn ít (từ 70%) → 🪫 */
const dot = (p: number) => (p >= 70 ? '🪫' : '🔋')
/** Thanh ô màu 10 ô: 🟩 phần còn lại, 🟥 phần đã dùng, ô ranh giới 🟨 (khi còn ô xanh) */
const colorBar = (p: number, w = 10) => {
  const green = Math.round((Math.max(0, Math.min(100, 100 - p)) / 100) * w)
  const used = w - green
  if (used === 0) return '🟩'.repeat(w)
  return '🟩'.repeat(green) + (green > 0 ? '🟨' + '🟥'.repeat(used - 1) : '🟥'.repeat(used))
}
const summary = (list: Limit[], now: number) =>
  list.length === 0
    ? 'Chưa có số liệu hạn mức (cần gói thuê bao; có sau lượt trả lời đầu tiên).'
    : list
        .map(l => {
          const r = left(l.resetsAt, now)
          const when = r === '' ? '' : ` · ${resetText(l.resetsAt, now)}`
          return `${dot(l.percentUsed)} ${info(l.kind).name.padEnd(11)} ${colorBar(l.percentUsed)}  ${l.percentUsed}%${when}`
        })
        .join('\n')

/** Ghi số liệu ra file cho skill đọc. Chỉ ghi khi đường dẫn hợp với hệ điều hành đang chạy. */
const writeOut = async ($: EngineInterface, outFile: string, list: Limit[]) => {
  if (!outFile || list.length === 0) return
  const isWinPath = /^[A-Za-z]:[\\/]/.test(outFile)
  const isWin = /win/i.test((await $.session.machine()).sysname)
  if (isWinPath !== isWin) return
  const now = await $.clock.now()
  const data = { updatedAt: new Date(now).toISOString(), limits: list, text: summary(list, now) }
  await $.fs.write(outFile, JSON.stringify(data, null, 2)).catch(() => undefined)
}

export const register: Register = (on, options) => {
  const outFile = typeof options?.outFile === 'string' ? options.outFile.trim() : ''

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    const u = await $.session.usage()
    await update($, limits, () => u.rateLimits)
    $.ui.status(undefined) // xoá dòng trạng thái mà bản 0.7.4 trở về trước đã ghi
    $.command.register({ name: 'han-muc', description: 'Xem hạn mức sử dụng; đổi thanh: đầy đủ → gọn → ẩn (hoặc /han-muc day|gon|an)' })
    return r
  })

  on('session.measure', async ($, e, next) => {
    const before = await read($, limits)
    await update($, limits, () => e.rateLimits)
    await writeOut($, outFile, e.rateLimits)
    for (const l of e.rateLimits) {
      const old = before.find(b => b.kind === l.kind)?.percentUsed ?? 0
      if (l.percentUsed >= 90 && old < 90) $.ui.toast(`⚠ ${info(l.kind).name}: đã dùng ${l.percentUsed}%`)
    }
    return next(e)
  })

  on('command.run', { command: 'han-muc' }, async ($, e) => {
    const a = e.args.trim().toLowerCase()
    const pick: Mode | undefined = a.startsWith('d') ? 'full' : a.startsWith('g') ? 'compact' : a.startsWith('a') ? 'hidden' : undefined
    const m = await update($, mode, v => pick ?? (v === 'full' ? 'compact' : v === 'compact' ? 'hidden' : 'full'))
    const fresh = (await $.session.usage()).rateLimits
    await update($, limits, () => fresh)
    const label = m === 'full' ? 'đầy đủ' : m === 'compact' ? 'gọn' : 'ẩn'
    return { text: `${summary(fresh, await $.clock.now())}\n(Thanh trên ô nhập: ${label} · /han-muc day|gon|an)` }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const m = await read($, mode)
    if (e.props.hasSurvey || m === 'hidden') return next(e)
    return draw($, e, m)
  })
}

async function draw($: EngineInterface, e: RenderInput<'AbovePrompt'>, m: Mode) {
  {

    const list = await read($, limits)
    const now = await $.clock.now()
    const { Box, Text, Image } = $.ui.resolve(e)

    const bar = (p: number) => (
      <Text>
        {cellColors(p).map((c, i) => <Text key={String(i)} color={c}>{i < 9 ? '█ ' : '█'}</Text>)}
      </Text>
    )

    if (list.length === 0) {
      return (
        <Box paddingX={1}>
          <Text color="subtle">◌ Hạn mức: chờ số liệu sau lượt trả lời đầu (cần gói thuê bao)</Text>
        </Box>
      )
    }

    // Cột tên và cột % có độ rộng cố định để các dòng thẳng hàng
    const rows = list.map(l => (
      <Box key={l.kind} flexDirection="row" gap={2}>
        <Box width={11}><Text color={C.text} wrap="truncate-end">{info(l.kind).name}</Text></Box>
        <Text>{dot(l.percentUsed)}</Text>
        {bar(l.percentUsed)}
        <Box width={4} justifyContent="flex-end"><Text color={tone(l.percentUsed)} weight="bold">{`${l.percentUsed}%`}</Text></Box>
        {l.resetsAt && <Text color={C.text} wrap="truncate-end">{resetText(l.resetsAt, now)}</Text>}
      </Box>
    ))
    const title = <Text color={C.title} weight="bold">✻ Hạn mức sử dụng</Text>

    // Khung cỡ cols × high (Box rỗng), ảnh absolute to hơn khung căn giữa dọc, chữ absolute vẽ sau cùng nên nằm trên.
    const cols = Math.min(255, Math.max(1, (e.viewport?.columns ?? 80) - (m === 'compact' ? 0 : 2)))
    const high = list.length + 1
    const fit = cover(cols, high)
    const bg = [
      <Box key="khung" width={cols} height={high} />,
      // Đặt cứng cỡ ô ảnh: không có width, thanh trên ô chat co ô ảnh bằng bề rộng khung nên ảnh bị thu nhỏ, hở mép.
      <Box key="anh" position="absolute" top={fit.top} left={fit.left} width={fit.c} height={fit.r} flexShrink={0}>
        <Image source={{ png: await bgPng($) }} columns={fit.c} rows={fit.r} alt=" " />
      </Box>,
    ]
    const body = <Box position="absolute" top={0} left={0} width={cols} flexDirection="column" paddingX={1}>{title}{rows}</Box>

    return m === 'compact' ? (
      <Box position="relative" flexDirection="column" overflow="hidden">{bg}{body}</Box>
    ) : (
      <Box position="relative" flexDirection="column" overflow="hidden" borderStyle="round" borderColor={C.title}>{bg}{body}</Box>
    )
  }
}
