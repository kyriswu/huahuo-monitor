import {cardHeading, cardText} from './card-layout.mjs';

const checkTitlePrefix = '检查并测试服务端代码 · ';
const changeHeading = /^(?:改动|变更|主要改动|主要变更|本次改动|本次变更|本次变更重点|变更内容|变更摘要|summary|what changed)[：:]?$/iu;

function point(value) {
 if (typeof value !== 'string') return '';
 const line = value.split(/[\r\n\u2028\u2029]/u,1)[0]
  .replace(/<[^>]*>/gu,'')
  .replace(/!?\[([^\]]+)\]\([^)]*\)/gu,'$1')
  .replace(/https?:\/\/\S+/giu,'')
  .replace(/`([^`]+)`/gu,'$1')
  .replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
 return Array.from(line).slice(0,160).join('');
}

function summaryPoints(body) {
 if (typeof body !== 'string') return [];
 const lines = body.slice(0,8192).replace(/<!--[\s\S]*?(?:-->|$)/gu,'').split(/\r\n|\r|\n/u);
 const points = new Set();
 let sectionLevel = 0;
 let fence = '';
 for (const rawLine of lines) {
  const line = rawLine.trim();
  const marker = /^(`{3,}|~{3,})(.*)$/u.exec(line);
  if (marker) {
   if (!fence) fence = marker[1];
   else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
   continue;
  }
  if (fence || !line) continue;
  const heading = /^(#{1,6})\s+(.+?)\s*#*$/u.exec(line);
  if (heading) {
   if (sectionLevel && heading[1].length <= sectionLevel) break;
   if (!sectionLevel && changeHeading.test(heading[2])) sectionLevel = heading[1].length;
   continue;
  }
  if (!sectionLevel || /^[<>]/u.test(line) || /^(?: {4}|\t)/u.test(rawLine)) continue;
  const item = point(line.replace(/^(?:[-+*]|\d+[.)])\s+/u,''));
  if (item) points.add(item);
  if (points.size === 3) break;
 }
 return [...points];
}

export function changeSummarySection(run, pr, commit) {
 const request = ['pull_request','pull_request_target'].includes(run.event);
 const exactPr = request ? pr?.head?.sha === run.head_sha :
  run.event === 'push' && pr?.merged_at && pr.merge_commit_sha === run.head_sha;
 let points = exactPr ? summaryPoints(pr.body) : [];
 if (!points.length) {
  const displayTitle = run.display_title ?? run.name;
  const snapshot = (request || run.event === 'push') && typeof displayTitle === 'string' && displayTitle.startsWith(checkTitlePrefix) ?
   displayTitle.slice(checkTitlePrefix.length) : '';
  const subject = commit?.sha === run.head_sha ? commit.commit?.message :
   run.head_commit?.id === run.head_sha ? run.head_commit?.message : '';
  const candidates = [exactPr ? pr.title : '',request ? snapshot : subject,request ? subject : snapshot];
  const title = candidates.map(point).find(text=>text && text !== run.head_branch && text !== 'refs/heads/'+run.head_branch
   && !/^merge (?:pull request|branch|remote-tracking branch|commit)\b/iu.test(text));
  if (title) points = [title];
 }
 return points.length ? [{tag:'hr'},cardHeading('本次变更'),
  ...points.map(text=>cardText(points.length > 1 ? '• '+text : text))] : [];
}
