/** An image transferred between renderer modules, independent of its origin. */
export type ImageSource = {
  width: number;
  height: number;
  blob: Promise<Blob | null>;
};
