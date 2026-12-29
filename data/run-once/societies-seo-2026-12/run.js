/*
 * Updates all society guides (the 13 from societies-2026-12 plus any society
 * already active from data/societies or DHA Multan) with verified SEO content,
 * clean heading hierarchy, internal links, and zero third-party links.
 *
 * Preserves existing cover/gallery images and attached phases, resolves inline
 * photo placeholders from the media library (or societies-2026-12/photos if
 * present), and clears caches via SocietyService.save(). Runs once on Linux
 * startup via SetupService, which then removes this folder.
 */
const fs = require('fs');
const path = require('path');

module.exports = async function run({ dir, connection, societies, media, log }) {
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'societies.json'), 'utf8'));
  const areas = connection.collection('areas');
  const library = connection.model('Media');
  const admin = await connection.collection('users').findOne({ role: 'ADMIN' }, { projection: { _id: 1 } });
  const cities = await connection.collection('cities').find({}, { projection: { name: 1 } }).toArray();
  const photosDir = path.join(dir, '..', 'societies-2026-12', 'photos');

  const updated = [];
  const skipped = [];
  const failed = [];

  const resolvePhoto = async (p, context) => {
    const had = await library.findOne({ originalName: p.name, folder: 'areas' }).select('url').lean();
    if (had && had.url) return had.url;
    const localFile = path.join(photosDir, p.name);
    if (!admin || !fs.existsSync(localFile)) return '';
    const buffer = fs.readFileSync(localFile);
    const doc = await media.uploadOne(
      { buffer, size: buffer.length, mimetype: 'image/webp', originalname: p.name },
      { folder: 'areas', context, ai: 'off' },
      String(admin._id),
    );
    await library.updateOne({ _id: doc._id }, { $set: { alt: p.alt, title: p.alt } });
    return doc.url;
  };

  for (const s of list) {
    const at = `${s.city}/${s.slug}`;
    try {
      const city = cities.find((c) => String(c.name).trim().toLowerCase() === s.city);
      const inCity = city ? await areas.find({ city: { $in: [city._id, String(city._id)] } }).toArray() : [];
      const area = inCity.find((a) => a.areaSlug === s.slug);
      if (!area) {
        skipped.push(`${at}: no such area`);
        continue;
      }
      if (area.mergedInto || area.kind === 'phase') {
        skipped.push(`${at}: merged or a phase`);
        continue;
      }

      const prev = area.guide || {};
      const alreadySociety = area.kind === 'society' || !!(prev.published || String(prev.overview || '').trim());
      if (!alreadySociety && !s.ensurePublished) {
        skipped.push(`${at}: not added yet`);
        continue;
      }

      const urls = {};
      for (const p of s.photos || []) {
        urls[p.key] = await resolvePhoto(p, s.context);
      }

      const coverUrl = String(prev.image || '').trim() || (s.cover ? urls[s.cover] || '' : '');
      const gallery =
        Array.isArray(prev.gallery) && prev.gallery.length
          ? prev.gallery
          : (s.gallery || []).map((k) => urls[k]).filter(Boolean);

      let overview = String(s.guide.overview || '');
      overview = overview.replace(/<figure[^>]*>[\s\S]*?\{\{(\w+)\}\}[\s\S]*?<\/figure>\s*/g, (full, k) =>
        urls[k] ? full.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), urls[k]) : '',
      );
      overview = overview.replace(/\{\{(\w+)\}\}/g, (_, k) => urls[k] || '');

      const guide = {
        ...s.guide,
        published: alreadySociety ? prev.published !== false : true,
        image: coverUrl,
        gallery,
        overview,
        website: '',
      };

      const setFields = {};
      if (Number.isFinite(s.lat) && Number.isFinite(s.lng) && (s.ensurePublished || !Number.isFinite(area.lat))) {
        setFields.lat = s.lat;
        setFields.lng = s.lng;
      }
      if (Object.keys(setFields).length || area.hidden) {
        await areas.updateOne(
          { _id: area._id },
          {
            ...(Object.keys(setFields).length ? { $set: setFields } : {}),
            $unset: { hidden: '', hiddenReason: '' },
          },
        );
      }

      const id = String(area._id);
      const now = await societies.adminGet(id);
      const free = (s.existing || [])
        .map((x) => inCity.find((a) => a.areaSlug === x))
        .filter((a) => a && !a.mergedInto && a.kind !== 'society' && (!a.parent || String(a.parent) === id));
      const phases = [
        ...now.phases,
        ...free
          .filter((a) => !now.phases.some((p) => p._id === String(a._id)))
          .map((a) => ({
            _id: String(a._id),
            image: (a.guide || {}).image,
            tagline: (a.guide || {}).tagline,
            overview: (a.guide || {}).overview,
          })),
      ];

      await societies.save(id, {
        kind: 'society',
        guide,
        phases: phases.map((p) => ({
          id: p._id,
          image: p.image || '',
          tagline: p.tagline || '',
          overview: p.overview || '',
        })),
      });
      updated.push(at);
      log(`society SEO guide updated: /societies/${at}`);
    } catch (e) {
      failed.push(`${at}: ${e && e.message}`);
    }
  }

  if (failed.length) throw new Error(`updated ${updated.length}, failed ${failed.join('; ')}`);
  return { updated, skipped };
};
