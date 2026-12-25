// node:string_decoder for a browser: only the terminal uses it, and no command runs here.
export class StringDecoder {
  constructor() {
    throw new Error("no command runs in the demo");
  }
}
