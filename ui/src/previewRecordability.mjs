export function canRecordPreview(isCapturing, hasFrame, canvas) {
  return Boolean(
    isCapturing &&
      hasFrame &&
      canvas &&
      canvas.width > 0 &&
      canvas.height > 0
  );
}
