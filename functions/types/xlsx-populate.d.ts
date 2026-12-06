declare module 'xlsx-populate' {
  interface Workbook {
    outputAsync(options?: { password?: string }): Promise<Buffer | Uint8Array>;
  }

  interface XlsxPopulateStatic {
    fromDataAsync(data: Buffer | Uint8Array | ArrayBuffer): Promise<Workbook>;
  }

  const XlsxPopulate: XlsxPopulateStatic;
  export = XlsxPopulate;
}
