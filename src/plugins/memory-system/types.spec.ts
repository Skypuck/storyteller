import { describe, expect, it } from 'vitest';
import {
  CharacterProfileRecordSchema,
  FieldPermissionSchema,
  MemoryTableNameSchema,
  ResourceInventoryRecordSchema,
  StoryTrackerRecordSchema,
  WikiEntrySchema,
  WorldInfoRecordSchema,
} from './types';

/** T1 验收：四表 + 小记的正常解析与非法拒绝（缺时间/缺人物即报错）。 */

const worldOk = {
  id: 'w1',
  round: 3,
  date: '三月初五',
  period: '黄昏',
  dayNight: '昼',
  region: '青州城外',
  scene: '破庙',
  areas: ['正殿', '后院'],
  alertState: '戒备森严',
  sceneLock: false,
  wikiRef: '事件_012',
  updatedRound: 3,
};

const characterOk = {
  id: 'c1',
  name: '阿砚',
  roleTags: ['镖师'],
  appearance: '灰衣短打',
  statusTags: ['健康'],
  location: '破庙',
  attitude: '信任主角',
  trustTags: ['生死之交'],
  keyExperience: '曾救主角一命',
  wikiRef: '人物_阿砚',
  updatedRound: 3,
};

const resourceOk = {
  id: 'r1',
  name: '金疮药',
  quantity: 2,
  kind: 'consumable',
  condition: '完好',
  owner: 'protagonist',
  cooldownRounds: 0,
  wikiRef: '事件_012',
  updatedRound: 3,
};

const trackerOk = {
  id: 't1',
  questName: '护送商队',
  questType: 'main',
  stage: 'active',
  goals: '把商队活着带进青州城',
  roundSummary: '庙外击退山贼，首领重伤，主角体力下降',
  entities: ['阿砚', '山贼首领'],
  milestone: '',
  wikiRef: '事件_012',
  updatedRound: 3,
};

const wikiOk = {
  heading: '事件_012',
  time: '三月初五黄昏',
  place: '破庙',
  actors: ['阿砚', '主角'],
  facts: '庙外击退山贼，敌方首领重伤，主角体力下降，战利品加2',
  entities: ['阿砚'],
};

describe('T1 四表契约 — 正常解析', () => {
  it('四表 + 小记合法输入全部通过', () => {
    expect(() => WorldInfoRecordSchema.parse(worldOk)).not.toThrow();
    expect(() => CharacterProfileRecordSchema.parse(characterOk)).not.toThrow();
    expect(() => ResourceInventoryRecordSchema.parse(resourceOk)).not.toThrow();
    expect(() => StoryTrackerRecordSchema.parse(trackerOk)).not.toThrow();
    expect(() => WikiEntrySchema.parse(wikiOk)).not.toThrow();
  });

  it('表名与权限枚举可解析', () => {
    expect(MemoryTableNameSchema.parse('world_info')).toBe('world_info');
    expect(FieldPermissionSchema.parse('whitelist')).toBe('whitelist');
    expect(FieldPermissionSchema.parse('system_only')).toBe('system_only');
  });
});

describe('T1 四表契约 — 非法拒绝', () => {
  it('缺时间（world_info 缺 date）即报错', () => {
    const bad = { ...worldOk, date: '' };
    expect(() => WorldInfoRecordSchema.parse(bad)).toThrow();
  });

  it('缺人物（character 缺 name / tracker 无 entities / wiki 无 actors）即报错', () => {
    expect(() => CharacterProfileRecordSchema.parse({ ...characterOk, name: '' })).toThrow();
    expect(() => StoryTrackerRecordSchema.parse({ ...trackerOk, entities: [] })).toThrow();
    expect(() => WikiEntrySchema.parse({ ...wikiOk, actors: [] })).toThrow();
  });

  it('场景锁定时缺 lockTag 即报错', () => {
    const bad = { ...worldOk, sceneLock: true };
    expect(() => WorldInfoRecordSchema.parse(bad)).toThrow();
  });

  it('数量为负 / 枚举写错 / 小记超 500 字即报错', () => {
    expect(() => ResourceInventoryRecordSchema.parse({ ...resourceOk, quantity: -1 })).toThrow();
    expect(() => ResourceInventoryRecordSchema.parse({ ...resourceOk, kind: '神器' })).toThrow();
    expect(() => StoryTrackerRecordSchema.parse({ ...trackerOk, stage: '摸鱼' })).toThrow();
    expect(() => WikiEntrySchema.parse({ ...wikiOk, facts: '事'.repeat(501) })).toThrow();
  });

  it('未知权限值即报错', () => {
    const bad = { ...worldOk, permissions: { date: '随便写' } };
    expect(() => WorldInfoRecordSchema.parse(bad)).toThrow();
  });
});
