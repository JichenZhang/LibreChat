import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { lstat, open } from 'node:fs/promises';
import type { HelpSourceSelection } from 'librechat-data-provider';

export const RADAR_INSTRUCTIONS =
  '如果绑定的是编号以 run- 开头的招标雷达运行记录，这是漏报反馈。请用户提供公告原文链接，或可查找的标题、来源和时间；将业务判断保存在私有摘要，沿用紧急程度与一次性批准。漏报反馈无需本期条目编号。对其他招标雷达版次反馈，坚持使用绑定版次和编号。若用户未说明条目则确认条目编号；询问这条机会是否值得跟进及理由。准备提交时用 radar_item 指定用户确认的条目编号；私有摘要记录本人业务判断。共享标题由系统从版次提取。沿用紧急程度建议和一次性确认。版次无法读取时请用户从固定版次链接重试，不能猜测条目或提交缺少版次依据的反馈。';

const namespace = 'tender-radar/';
const maxEditionBytes = 2001; // Radar's 2000-byte preview plus its final newline.

export function isRadarEdition(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(namespace);
}

export function radarSharedFeedback(id: string, text: string, number?: number) {
  const edition = id.slice(namespace.length);
  if (edition.startsWith('run-')) {
    if (!text.startsWith('招标雷达运行记录\n')) return undefined;
    return {
      title: edition + ' · 招标雷达漏报反馈',
      description: '业务方报告本轮未展示的招标机会。',
      module: 'tender-radar',
      expected_change: '核对公告来源与采集、审核记录。',
    };
  }
  const items = text.split('\n\n').flatMap((section) => {
    const match = /^(\d+)、([^\r\n]+)/.exec(section);
    return match ? [{ number: Number(match[1]), title: match[2] }] : [];
  });
  const item =
    number === undefined && items.length === 1
      ? items[0]
      : items.find((item) => item.number === number);
  if (!item) return undefined;
  const prefix = edition + ' · 第' + item.number + '条 · ';
  // Keep the public issue title within Help's UTF-8 byte limit.
  let title = prefix;
  for (const character of item.title) {
    if (Buffer.byteLength(title + character) > 240) break;
    title += character;
  }
  return {
    title,
    description: '对该版次招标机会的业务反馈。',
    module: 'tender-radar',
    expected_change: '复核该机会与业务需求的匹配度。',
  };
}

export async function readRadarEdition(
  selection: Extract<HelpSourceSelection, { kind: 'document' }>,
  siteURL: string,
) {
  const edition = selection.id.slice(namespace.length);
  const directory = process.env.GARDEN_RADAR_EDITION_DIR;
  if (
    !directory ||
    !isAbsolute(directory) ||
    !isRadarEdition(selection.id) ||
    !/^(run-)?\d{4}-\d{2}-\d{2}-[a-f0-9]{12}$/.test(edition) ||
    !selection.version ||
    !/^[a-f0-9]{64}$/.test(selection.version) ||
    selection.section !== undefined ||
    selection.heading !== undefined
  )
    throw new Error('SOURCE_UNAVAILABLE');

  const file = join(directory, edition + '.txt');
  if (!(await lstat(file)).isFile()) throw new Error('SOURCE_UNAVAILABLE');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const buffer = Buffer.alloc(maxEditionBytes + 1);
  let size = 0;
  try {
    if (!(await handle.stat()).isFile()) throw new Error('SOURCE_UNAVAILABLE');
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
  } finally {
    await handle.close();
  }

  const bytes = buffer.subarray(0, size);
  if (
    !size ||
    size > maxEditionBytes ||
    createHash('sha256').update(bytes).digest('hex') !== selection.version
  )
    throw new Error('SOURCE_UNAVAILABLE');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (
    !text.endsWith('期号 ' + edition + '\n') ||
    (edition.startsWith('run-') && !text.startsWith('招标雷达运行记录\n'))
  )
    throw new Error('SOURCE_UNAVAILABLE');
  const url = new URL('/tender-radar/' + edition + '.html', siteURL).href;

  return {
    id: selection.id,
    revision: selection.version,
    label: '招标雷达 · ' + edition,
    heading: undefined,
    content: text,
    range: (edition.startsWith('run-') ? 'Frozen Radar run: ' : 'Frozen numbered edition: ') + url,
  };
}
