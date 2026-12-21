const TEXT_EXT = /\.(?:txt|md|markdown|log|csv|tsv|jsonl?|ya?ml|toml|ini|cfg|conf|xml|html?|css|scss|[cm]?js|tsx?|jsx|vue|svelte|py|rb|rs|go|java|kt|sh|ps1|bat|cmd|sql|c|cc|cpp|h|hpp|cs|tex|rst|svg)$/i;
export function droppedFileKind(file) {
  if (/^image\//i.test(file.type) || /\.(?:png|jpe?g|webp|gif|bmp|ico|avif)$/i.test(file.name)) return 'image';
  if (/^text\//i.test(file.type) || TEXT_EXT.test(file.name)) return 'source';
  return 'mention';
}
export function pathMention(path) { return `@"${path.replaceAll('"', '""')}" `; }
export function sourceMarker(path) { return `[[source:${encodeURIComponent(path).replaceAll(']', '%5D')}]]`; }
export function decodeSource(token) {
  try { return decodeURIComponent(token); } catch { return ''; }
}
