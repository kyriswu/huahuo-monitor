function plainText(content) {
 return {tag:'plain_text',content};
}

export function notificationHeader(template, title, subtitle, repository, branch) {
 const tags = [[repository.split('/')[1],'neutral'],[branch,branch === 'main' ? 'red' : 'blue']];
 return {
  template,
  title:plainText(title),
  subtitle:plainText(subtitle),
  text_tag_list:tags.map(([label,color])=>({tag:'text_tag',text:plainText(label),color})),
 };
}

export function cardHeading(title) {
 return {tag:'markdown',content:'**'+title+'**'};
}

export function cardText(content) {
 return {tag:'div',text:plainText(content)};
}

export function cardField(label, value) {
 return [cardHeading(label),cardText(value)];
}

export function metadataColumn(label, value) {
 return {tag:'column',width:'weighted',weight:1,vertical_align:'top',
  elements:cardField(label,value)};
}

export function describeDuration(startedAt, completedAt) {
 const start = new Date(startedAt).getTime();
 const end = new Date(completedAt).getTime();
 if (!Number.isFinite(start) || !Number.isFinite(end) || startedAt == null || completedAt == null || end < start) return null;
 const seconds = Math.floor((end - start) / 1000);
 return seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
}
