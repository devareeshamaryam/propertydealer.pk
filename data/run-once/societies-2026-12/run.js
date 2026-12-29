/*
 * Thirteen society guides (Lahore, Islamabad, Karachi, Multan) and their
 * pictures. Run once by the API after a deploy (apps/api/src/setup), which
 * then deletes this whole folder. The pictures end up in uploads/areas and in
 * the media library; the text can be edited in Dashboard → Societies.
 *
 * A society that already has a guide written is left exactly as it is, so a
 * second try after a failure only does what is missing.
 */
const fs = require('fs');
const path = require('path');

module.exports = async function run({ dir, connection, societies, media, log }) {
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'societies.json'), 'utf8'));
  const areas = connection.collection('areas');
  const library = connection.model('Media');
  const admin = await connection.collection('users').findOne({ role: 'ADMIN' }, { projection: { _id: 1 } });
  if (!admin) throw new Error('No ADMIN user to own the pictures');
  const cities = await connection.collection('cities').find({}, { projection: { name: 1 } }).toArray();
  const done = [];
  const kept = [];
  const failed = [];

  const picture = async (p, context) => {
    const had = await library.findOne({ originalName: p.name, folder: 'areas' }).select('url').lean();
    if (had && had.url) return had.url;
    const buffer = fs.readFileSync(path.join(dir, 'photos', p.name));
    const doc = await media.uploadOne({ buffer, size: buffer.length, mimetype: 'image/webp', originalname: p.name }, { folder: 'areas', context, ai: 'off' }, String(admin._id));
    await library.updateOne({ _id: doc._id }, { $set: { alt: p.alt, title: p.alt } });
    return doc.url;
  };

  for (const s of list) {
    const at = `${s.city}/${s.slug}`;
    try {
      const city = cities.find((c) => String(c.name).trim().toLowerCase() === s.city);
      const inCity = city ? await areas.find({ city: { $in: [city._id, String(city._id)] } }).toArray() : [];
      const area = inCity.find((a) => a.areaSlug === s.slug);
      if (!area) { kept.push(`${at}: no such area`); continue; }
      if (area.mergedInto || area.kind === 'phase') { kept.push(`${at}: merged or a phase`); continue; }
      if (area.guide && (area.guide.published || String(area.guide.overview || '').trim())) { kept.push(`${at}: already written`); continue; }

      const urls = {};
      for (const p of s.photos) urls[p.key] = await picture(p, s.context);
      const guide = { ...s.guide, published: true, image: urls[s.cover], gallery: s.gallery.map((k) => urls[k]) };
      guide.overview = guide.overview.replace(/\{\{(\w+)\}\}/g, (_, k) => urls[k]);

      // The pin (some were missing or in another part of the city), and shown again if it was hidden.
      await areas.updateOne({ _id: area._id }, { $set: { lat: s.lat, lng: s.lng }, $unset: { hidden: '', hiddenReason: '' } });

      const id = String(area._id);
      const now = await societies.adminGet(id);
      const free = s.existing.map((x) => inCity.find((a) => a.areaSlug === x)).filter((a) => a && !a.mergedInto && a.kind !== 'society' && (!a.parent || String(a.parent) === id));
      const phases = [...now.phases, ...free.filter((a) => !now.phases.some((p) => p._id === String(a._id))).map((a) => ({ _id: String(a._id), image: (a.guide || {}).image, tagline: (a.guide || {}).tagline, overview: (a.guide || {}).overview }))];
      await societies.save(id, { kind: 'society', guide, phases: phases.map((p) => ({ id: p._id, image: p.image || '', tagline: p.tagline || '', overview: p.overview || '' })) });
      done.push(at);
      log(`society guide added: /societies/${at}`);
    } catch (e) {
      failed.push(`${at}: ${e && e.message}`);
    }
  }
  if (failed.length) throw new Error(`added ${done.length}, failed ${failed.join('; ')}`);
  return { added: done, left: kept };
};
