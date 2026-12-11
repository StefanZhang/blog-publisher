// Same file in both repositories. A new route, service or dependency needs review.
const editable = /^src\/(?:pages\/(?:[a-zA-Z0-9_-]+|\[(?:\.\.\.)?[a-zA-Z0-9_-]+\])(?:\/(?:[a-zA-Z0-9_-]+|\[(?:\.\.\.)?[a-zA-Z0-9_-]+\]))*\.astro|layouts\/BaseLayout\.astro|lib\/(?:reading|likes|comments)\.ts)$/;
const extensible = /^src\/(?:styles\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.css|components\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.astro|client\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:js|ts))$/;

export function frontendPath(filename) {
  return typeof filename === 'string' && (editable.test(filename) || extensible.test(filename));
}
export function frontendChange(file) {
  return !!file && !file.previous_filename && frontendPath(file.filename) &&
    (file.status === 'modified' || (file.status === 'added' && extensible.test(file.filename)));
}
