'use strict';
const { crc32 } = require('./png');

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;

function findEocd(zipBuf) {
  for (let i = zipBuf.length - 22; i >= 0; i--) {
    if (zipBuf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

// Fuegt eine Datei (unkomprimiert) in ein bestehendes ZIP/APK ein.
function appendStored(zipBuf, entryName, data) {
  const eocd = findEocd(zipBuf);
  if (eocd < 0) throw new Error('APK ist keine gueltige ZIP-Datei');

  const totalEntries = zipBuf.readUInt16LE(eocd + 10);
  const cdSize = zipBuf.readUInt32LE(eocd + 12);
  const cdOffset = zipBuf.readUInt32LE(eocd + 16);
  const commentLen = zipBuf.readUInt16LE(eocd + 20);

  const nameBuf = Buffer.from(entryName, 'utf8');
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0, 6); // flags
  local.writeUInt16LE(0, 8); // method: stored
  local.writeUInt16LE(0, 10); // time
  local.writeUInt16LE(0, 12); // date
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  const localEntry = Buffer.concat([local, nameBuf, data]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(CENTRAL_SIG, 0);
  central.writeUInt16LE(20, 4); // version made by
  central.writeUInt16LE(20, 6); // version needed
  central.writeUInt16LE(0, 8); // flags
  central.writeUInt16LE(0, 10); // method
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(cdOffset, 42); // offset of local header
  const centralEntry = Buffer.concat([central, nameBuf]);

  const before = zipBuf.subarray(0, cdOffset);
  const oldCentral = zipBuf.subarray(cdOffset, cdOffset + cdSize);
  const comment = zipBuf.subarray(eocd + 22, eocd + 22 + commentLen);

  const newCdOffset = before.length + localEntry.length;
  const newCd = Buffer.concat([oldCentral, centralEntry]);

  const newEocd = Buffer.alloc(22);
  newEocd.writeUInt32LE(EOCD_SIG, 0);
  newEocd.writeUInt16LE(0, 4);
  newEocd.writeUInt16LE(0, 6);
  newEocd.writeUInt16LE(totalEntries + 1, 8);
  newEocd.writeUInt16LE(totalEntries + 1, 10);
  newEocd.writeUInt32LE(newCd.length, 12);
  newEocd.writeUInt32LE(newCdOffset, 16);
  newEocd.writeUInt16LE(comment.length, 20);

  return Buffer.concat([before, localEntry, newCd, newEocd, comment]);
}

// Liest die Dateinamen aus dem zentralen Verzeichnis eines ZIP/APK.
function listEntries(zipBuf) {
  const eocd = findEocd(zipBuf);
  if (eocd < 0) return [];
  const totalEntries = zipBuf.readUInt16LE(eocd + 10);
  let pos = zipBuf.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < totalEntries && pos + 46 <= zipBuf.length; i++) {
    if (zipBuf.readUInt32LE(pos) !== CENTRAL_SIG) break;
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    names.push(zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8'));
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

module.exports = { appendStored, listEntries };
