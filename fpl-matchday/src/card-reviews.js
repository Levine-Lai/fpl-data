// Filenames stay stable when a new drawing is appended or old artwork is recovered.
export function reviewFor(saved, versions) {
  if (saved?.byFile) return saved;
  if (!saved) return { final: null, byFile: {} };
  // The original workbench had just one review per player/tier.
  const { file } = versions.find(version => version.legacy) ?? versions.at(-1);
  const { status, ...values } = saved;
  return {
    final: status === 'approved' ? file : null,
    byFile: { [file]: { ...values, revise: status === 'revise' } },
  };
}

export function reviewStatus(review, file) {
  if (review.final === file) return 'approved';
  return review.byFile[file]?.revise ? 'revise' : 'review';
}

export function updateReview(review, file, values, status) {
  let final = review.final;
  if (status === 'approved') final = file;
  else if (final === file) final = null;
  return { final, byFile: { ...review.byFile, [file]: { ...values, revise: status === 'revise' } } };
}

export function selectedVersion(versions, review, previewFile) {
  return versions.find(version => version.file === previewFile)
    ?? versions.find(version => version.file === review.final)
    ?? versions.at(-1);
}
