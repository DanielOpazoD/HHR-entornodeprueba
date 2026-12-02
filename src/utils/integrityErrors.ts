/**
 * Error thrown when a significant loss of data is detected during a save operation.
 */
export class DataRegressionError extends Error {
  constructor(
    message: string,
    public localDensity: number,
    public remoteDensity: number
  ) {
    super(message);
    this.name = 'DataRegressionError';
  }
}

/**
 * Error thrown when a record in the cloud has a newer schema version than the local app.
 */
export class VersionMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VersionMismatchError';
  }
}
