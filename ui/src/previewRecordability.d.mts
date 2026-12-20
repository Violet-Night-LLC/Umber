export interface CanvasDimensions {
  width: number;
  height: number;
}

export declare function canRecordPreview(
  isCapturing: boolean,
  hasFrame: boolean,
  canvas: CanvasDimensions | null
): boolean;
