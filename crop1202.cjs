const sharp = require('sharp');
const dir = 'C:/Users/aiqing/Desktop/ol2/锦标赛板块/1201/';
const out = 'C:/Users/aiqing/AppData/Local/Temp/';
(async () => {
  const f1 = dir + '微信图片_20261202104243_53709_111.jpg';
  const m1 = await sharp(f1).metadata();
  await sharp(f1).extract({ left: Math.round(m1.width * 0.50), top: Math.round(m1.height * 0.40), width: Math.round(m1.width * 0.50), height: Math.round(m1.height * 0.42) })
    .resize({ width: 1400 }).png().toFile(out + 'g1-right.png');
  await sharp(f1).extract({ left: Math.round(m1.width * 0.18), top: Math.round(m1.height * 0.30), width: Math.round(m1.width * 0.25), height: Math.round(m1.height * 0.10) })
    .resize({ width: 900 }).png().toFile(out + 'g1-name.png');
  await sharp(f1).extract({ left: Math.round(m1.width * 0.16), top: Math.round(m1.height * 0.40), width: Math.round(m1.width * 0.40), height: Math.round(m1.height * 0.42) })
    .resize({ width: 1400 }).png().toFile(out + 'g1-left.png');

  const f2 = dir + '微信图片_20261202104242_53707_111.jpg';
  const m2 = await sharp(f2).metadata();
  await sharp(f2).extract({ left: Math.round(m2.width * 0.18), top: Math.round(m2.height * 0.32), width: Math.round(m2.width * 0.28), height: Math.round(m2.height * 0.09) })
    .resize({ width: 900 }).png().toFile(out + 'g2-name.png');
  await sharp(f2).extract({ left: Math.round(m2.width * 0.50), top: Math.round(m2.height * 0.40), width: Math.round(m2.width * 0.50), height: Math.round(m2.height * 0.42) })
    .resize({ width: 1400 }).png().toFile(out + 'g2-right.png');

  const f3 = dir + '微信图片_20261202104243_53708_111.jpg';
  const m3 = await sharp(f3).metadata();
  await sharp(f3).extract({ left: Math.round(m3.width * 0.18), top: Math.round(m3.height * 0.32), width: Math.round(m3.width * 0.28), height: Math.round(m3.height * 0.09) })
    .resize({ width: 900 }).png().toFile(out + 'g3-name.png');
  console.log('ok');
})();
