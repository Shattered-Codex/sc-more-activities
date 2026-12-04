/**
 * Tile coordinates for a tile centered on a canvas point.
 *
 * Foundry v14 places a tile by its texture anchor, the tile's center by
 * default, while v13 places it by its top-left corner. Both rotate a tile
 * around its center. Data built for v13 shifts every v14 tile up and to the
 * left by half its size.
 */
export class ScTilePosition {
  /**
   * @param {{x: number, y: number}} center  Where the tile's center goes.
   * @param {number} width                   The tile width in pixels.
   * @param {number} height                  The tile height in pixels.
   * @returns {{x: number, y: number, texture: object}}  The position and the
   *   texture anchor fields to merge into the Tile data.
   */
  static centeredOn(center, width, height) {
    if (Number(game?.release?.generation) < 14) {
      return {
        x: Math.round(center.x - (width / 2)),
        y: Math.round(center.y - (height / 2)),
        texture: {}
      };
    }
    // The anchor is set explicitly so the position does not rely on the field default.
    return {
      x: Math.round(center.x),
      y: Math.round(center.y),
      texture: { anchorX: 0.5, anchorY: 0.5 }
    };
  }
}
