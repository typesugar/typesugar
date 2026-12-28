// "Another library".
export class Links {
  constructor(readonly to: Map<number, number[]>) {}
}
export interface Link {
  src: number;
  dst: number;
}
export class SubLinks extends Links {}
