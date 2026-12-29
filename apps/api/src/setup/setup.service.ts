import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import * as fs from 'fs';
import * as path from 'path';
import { Package } from '@rent-ghar/db/schemas/package.schema';
import { Page } from '@rent-ghar/db/schemas/page.schema';
import { RevalidateService } from '../revalidate/revalidate.service';
import { SocietyService } from '../area/society.service';
import { MediaService } from '../media/media.service';
import { PLAN_BENEFITS, STATIC_PAGES } from './setup-content';

/*
 * One-time data changes that ship with a release and run by themselves after
 * the deploy (`pm2 restart all`), so nothing has to be done by hand on the
 * server. Each job runs once — a document in `datamigrations` records it —
 * in one process only, ~40 s after start. AUTO_SETUP=false switches it off.
 *
 *   plans-v2         the benefits on the five plans (matched by name; prices
 *                    and listing limits untouched)
 *   static-pages-v1  About, Contact, Privacy Policy and Terms as Static Pages
 *                    (only those that do not exist yet)
 *   plans-v3         agent accounts on Agency too (3; Agency Plus 10), and
 *                    more listings and featured slots on both agency plans so
 *                    the agents have room. Numbers only ever go up — an
 *                    admin's higher figure stays — and prices are untouched.
 *                    Free's description now says a listing runs for a month.
 *   plans-v4-profile the public profile page becomes a plan benefit: on for
 *                    paid plans, off for Free (packages that already have the
 *                    switch set are left alone).
 *   brand-name-v1    "PropertyDealer" written as two words, "Property Dealer":
 *                    the Site name setting (when it is still the old default),
 *                    the copyright line and default title, and the four
 *                    built-in Static Pages. Addresses (propertydealer.pk) and
 *                    URLs are left alone.
 *   run-once:<name>  a folder data/run-once/<name>/ with a run.js: content
 *                    that ships with a release, with its pictures. Run once
 *                    on the server, then the folder deletes itself.
 */
@Injectable()
export class SetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SetupService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Package.name) private readonly packages: Model<Package>,
    @InjectModel(Page.name) private readonly pages: Model<Page>,
    private readonly revalidate: RevalidateService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onApplicationBootstrap() {
    if ((process.env.AUTO_SETUP ?? 'true').toLowerCase() === 'false') return;
    setTimeout(() => void this.run().catch((e) => this.logger.error(`Setup failed: ${e?.message}`)), 40_000).unref?.();
  }

  private async claim(id: string): Promise<boolean> {
    const col = this.connection.collection('datamigrations');
    try {
      await col.insertOne({ _id: id as any, status: 'running', startedAt: new Date() });
      return true;
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
      const retry = await col.findOneAndUpdate(
        { _id: id as any, $or: [{ status: 'failed' }, { status: 'running', startedAt: { $lt: new Date(Date.now() - 3600_000) } }] },
        { $set: { status: 'running', startedAt: new Date() } },
      );
      return !!retry;
    }
  }

  private async finish(id: string, status: 'done' | 'failed', result: unknown) {
    await this.connection.collection('datamigrations').updateOne({ _id: id as any }, { $set: { status, result, finishedAt: new Date() } });
  }

  private async job(id: string, fn: () => Promise<unknown>) {
    if (!(await this.claim(id))) return;
    try {
      const result = await fn();
      await this.finish(id, 'done', result);
      this.logger.log(`${id}: ${JSON.stringify(result)}`);
    } catch (err: any) {
      await this.finish(id, 'failed', err?.message ?? String(err));
      this.logger.error(`${id} failed: ${err?.message}`);
    }
  }

  private async run() {
    await this.job('plans-v2', () => this.plans());
    await this.job('static-pages-v1', () => this.staticPages());
    await this.job('brand-name-v1', () => this.brandName());
    await this.job('plans-v3', () => this.plansV3());
    await this.job('plans-v4-profile', () => this.plansProfile());
    await this.job('plans-v5-limits', () => this.plansV5Limits());
    await this.runOnce();
  }

  /**
   * data/run-once/<name>/run.js — run once, then its folder is removed. Not on
   * Windows: a developer's PC can be connected to the live database, and the
   * pictures would be saved on that PC instead of the server.
   */
  private async runOnce() {
    if (process.platform === 'win32') return;
    const cwd = process.cwd();
    const base = path.join(cwd.includes(path.join('apps', 'api')) ? path.join(cwd, '..', '..') : cwd, 'data', 'run-once');
    if (!fs.existsSync(base)) return;
    for (const name of fs.readdirSync(base).sort()) {
      const dir = path.join(base, name);
      const script = path.join(dir, 'run.js');
      if (!fs.existsSync(script)) continue;
      const id = `run-once:${name}`;
      await this.job(id, async () =>
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require(script)({
          dir,
          connection: this.connection,
          societies: this.moduleRef.get(SocietyService, { strict: false }),
          media: this.moduleRef.get(MediaService, { strict: false }),
          log: (m: string) => this.logger.log(m),
        }),
      );
      // Only a finished job removes its folder; a failed one is tried again on the next start.
      const row = await this.connection.collection('datamigrations').findOne({ _id: id as any });
      if (row?.status === 'done') fs.rmSync(dir, { recursive: true, force: true });
    }
    if (!fs.readdirSync(base).length) fs.rmdirSync(base);
  }

  /**
   * Bigger limits on every plan: Free gives 7 live listings with no time
   * limit, and each paid plan rises from there. Only ever raised — a number
   * the admin set higher stays — and the plan's own wording ("5 live
   * listings", "a month") follows the new numbers.
   */
  private async plansV5Limits() {
    const AT_LEAST: Record<string, { propertyLimit: number; featuredListings: number; teamMembers?: number }> = {
      free: { propertyLimit: 7, featuredListings: 0 },
      starter: { propertyLimit: 20, featuredListings: 2 },
      dealer: { propertyLimit: 50, featuredListings: 5 },
      agency: { propertyLimit: 150, featuredListings: 20, teamMembers: 3 },
      'agency plus': { propertyLimit: 400, featuredListings: 50, teamMembers: 10 },
    };
    const updated: string[] = [];
    for (const pkg of await this.packages.find().exec()) {
      const p: any = pkg;
      const name = String(pkg.name).trim().toLowerCase();
      const key = AT_LEAST[name] ? name : Number(p.price ?? 0) <= 0 ? 'free' : '';
      const target = AT_LEAST[key];
      if (!target) continue;
      for (const [k, v] of Object.entries(target)) p[k] = Math.max(Number(p[k] ?? 0), v as number);
      const limit = Number(p.propertyLimit);
      const featured = Number(p.featuredListings);
      if (Array.isArray(p.features)) {
        p.features = p.features.map((f: unknown) => {
          const line = String(f ?? '');
          if (/^\s*\d+\s+live listings?\b/i.test(line)) return `${limit} live listings${key === 'free' ? ' — no time limit' : ''}`;
          if (/^\s*\d+\s+featured listings?\b/i.test(line)) return line.replace(/^\s*\d+\s+featured listings?/i, `${featured} featured listing${featured === 1 ? '' : 's'}`);
          if (key === 'free' && /(stays live for a month|renew it for free|a month)/i.test(line)) return 'No time limit — listings stay live';
          return line;
        });
      }
      if (key === 'free' && /(a month|renew it for free|no expiry)/i.test(String(p.description ?? ''))) {
        p.description = `Start listing today — no card needed. ${limit} live listings, free, with no time limit.`;
      }
      await pkg.save();
      updated.push(`${pkg.name}: ${limit} listings, ${featured} featured`);
    }
    void this.revalidate.revalidate({ tags: ['packages'], paths: ['/', '/packages'] });
    return { updated };
  }

  /** The profile page as a plan benefit: on for the paid plans, off for Free — only where nobody has set it yet. */
  private async plansProfile() {
    const set: string[] = [];
    for (const pkg of await this.packages.find({ profilePage: { $exists: false } }).exec()) {
      (pkg as any).profilePage = Number((pkg as any).price ?? 0) > 0;
      await pkg.save();
      set.push(`${pkg.name}: ${(pkg as any).profilePage ? 'on' : 'off'}`);
    }
    void this.revalidate.revalidate({ tags: ['packages', 'agents'], paths: ['/', '/packages'] });
    return { set };
  }

  private async plansV3() {
    const AT_LEAST: Record<string, { teamMembers: number; propertyLimit: number; featuredListings: number }> = {
      agency: { teamMembers: 3, propertyLimit: 80, featuredListings: 15 },
      'agency plus': { teamMembers: 10, propertyLimit: 200, featuredListings: 40 },
    };
    const updated: string[] = [];
    for (const pkg of await this.packages.find().exec()) {
      const key = String(pkg.name).trim().toLowerCase();
      const p: any = pkg;
      const target = AT_LEAST[key];
      if (target) {
        for (const [k, v] of Object.entries(target)) p[k] = Math.max(Number(p[k] ?? 0), v);
        // The built-in wording only — an admin's own description stays.
        if (key === 'agency' && p.description === 'For established agencies that want to stand out.') p.description = 'For established agencies with a few agents.';
        if (key === 'agency plus' && p.description === 'For agencies with a team of agents.') p.description = 'For bigger agencies with a team of agents.';
        await pkg.save();
        updated.push(pkg.name);
      } else if ((key === 'free' || Number(p.price ?? 0) <= 0) && /no expiry/i.test(String(p.description ?? ''))) {
        p.description = 'Start listing today — no card needed. Your listing stays live for a month; renew it for free.';
        await pkg.save();
        updated.push(pkg.name);
      }
    }
    void this.revalidate.revalidate({ tags: ['packages'], paths: ['/', '/packages'] });
    return { updated };
  }

  private async brandName() {
    // "PropertyDealer" and "PropertyDealer.pk" as a name → "Property Dealer"; never inside a URL or an email address.
    const fix = (v: unknown) =>
      typeof v === 'string' ? v.replace(/(?<![\w/@.-])PropertyDealer(?:\.pk)?(?![\w@-])/g, 'Property Dealer') : v;
    const settings = this.connection.collection('site_settings');
    const s: any = await settings.findOne({ key: 'site' });
    const set: Record<string, unknown> = {};
    if (s) {
      if (s.siteName === 'PropertyDealer' || s.siteName === 'PropertyDealer.pk') set.siteName = 'Property Dealer';
      for (const k of ['copyrightText', 'seoTitle', 'seoDescription', 'footerAbout', 'tagline']) {
        if (typeof s[k] === 'string' && fix(s[k]) !== s[k]) set[k] = fix(s[k]);
      }
      if (Object.keys(set).length) await settings.updateOne({ _id: s._id }, { $set: set });
    }
    const pages: string[] = [];
    for (const doc of await this.pages.find({ slug: { $in: STATIC_PAGES.map((p) => p.slug) } }).exec()) {
      let changed = false;
      for (const k of ['title', 'metaTitle', 'metaDescription', 'content'] as const) {
        const before = (doc as any)[k];
        const after = fix(before);
        if (after !== before) {
          (doc as any)[k] = after;
          changed = true;
        }
      }
      if (changed) {
        await doc.save();
        pages.push(doc.slug);
      }
    }
    void this.revalidate.revalidate({ tags: ['site-settings', 'pages', ...pages.map((x) => `page:slug:${x}`)], paths: ['/', ...pages.map((x) => `/${x}`)] });
    return { settings: Object.keys(set), pages };
  }

  private async plans() {
    const all = await this.packages.find().exec();
    const updated: string[] = [];
    for (const pkg of all) {
      const benefits = PLAN_BENEFITS[String(pkg.name).trim().toLowerCase()];
      if (!benefits) continue;
      Object.assign(pkg, benefits.perks, { features: benefits.features });
      if (benefits.description) pkg.description = benefits.description;
      await pkg.save();
      updated.push(pkg.name);
    }
    void this.revalidate.revalidate({ tags: ['packages'], paths: ['/', '/packages'] });
    return { updated };
  }

  private async staticPages() {
    const created: string[] = [];
    for (const page of STATIC_PAGES) {
      if (await this.pages.exists({ slug: page.slug })) continue;
      await this.pages.create({ ...page, status: 'PUBLISHED' });
      created.push(page.slug);
    }
    void this.revalidate.revalidate({ tags: ['pages', ...created.map((s) => `page:slug:${s}`)], paths: created.map((s) => `/${s}`) });
    return { created };
  }
}

