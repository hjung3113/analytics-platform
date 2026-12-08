import { createHash } from 'node:crypto';
import type { KnownFailure } from './endpoint-outcomes.known-failures';

// The v0.62.0 cutoff fingerprints the original tuples, so deleting a row never frees
// a slot for a new exception. Keep this cutoff fixed while removing knownFailures rows.
const FINGERPRINT_HEX_LENGTH = 16;
const releaseFailureFingerprints = new Set(`
00d7e844e6429c1a 012cc9c2c5f2dba1 01bec11d78fb6337 06467ce856d9d273 0723523e172b5e22
09f86d368030df56 0a55c67a80c04de4 0edaba575ab53823 0f859d880d78c5d0 10b050d32a9ac7b2
11131a51478928b3 115a884477056b54 16fe032f102490a9 1ace23109f379af4 1d219e020a7690ca
1edfdecc73b27b3e 20b990e37bd66781 23578a0cd671f868 32f3feacd9e620f7 35fdf95a2c1f7ed4
3767537f6e59419a 3d19112de077bd9c 3d4c04e20bed4b62 42f85bac3f86d485 47fc6818267d24e6
49d23f711c0de1dd 4e94459633a47c36 56dc6dda68a565ac 5a83f16ed4ad331b 5b547908e93cf4b3
5d349c150da6f889 64d01505e51390a1 698e826549599dc4 6b6dc593665be02e 6c3a10c74343908a
6dd0b1532efaac79 6e3c10309ec4d051 6e48896675f8d53f 715723d4a6e0cb86 71872012e6b9b2da
7572a1a440c2d389 77f2117f1b4dcf4d 7907bfb52231d066 7ed6b0b67ed5fbad 8246925627385594
827e98c087481a96 85ab6b54eac75b2b 882d924136ab56b3 8964620db6c09ad7 8f7d69f1065478bc
918a67e146d2ef7e 92724c25ffe8b2e4 9a348053ac97f0fd 9ab6b6d4edc3df70 9dd6f112c03152f7
9e63cf42a0587fc0 9e9f207159607fb9 a1a82e25209a8820 a48f064d0cfd0c4d a63655158c170f8d
a71e82b59b7a72d6 ae426bb99b42a758 af91bd1b907a85eb b1ec250bb8c3d736 b4035c29f0db8288
b557b1bf992ad1d9 b5d87fa351ba6216 b9dd7d839901cbd5 b9dfc220904bc875 bbda9b298cf5dd28
c09093d977fd833f c13510f642b12383 c27f3645211ec5e5 c2950be22ac82766 c843e1ac674c93e8
cbe2e0b2f73dd25a cdd21ab0d03857d6 d0c157443aae9487 d23638fa13cc3368 d26c438317dceb03
d32a5fcced32b763 d50d84d70111bddb d59030587cbe18c7 dc0f5c39495aef73 dce1e8c9a56c30c6
dcefe2b5eccaec2e dddad44991883045 e413a143bc308f26 e647e456932f4a27 e680cb187758d4e7
e947dd45a1a79034 ea2affc198651e73 ed91f66f1349a6e2 ee79848c89319dbd f62d5a09b3601da2
f7d2386b33e8578e f91e277c315f2e45 fea40dafcf9bac48 fef12043dc23c5c9
fb0361f04c8538e6 1c06cf6de69fa762 2561b884a6e9aa13 210895e9c8fc0d75 aba30f04099c7baf
41cd09e01c1d171e 5986c7e9d914818f d5e4bee29c5b244c 11c44687d0749c27 36d45b16f25ec8bf
34868569ab3c705a ee109ab850f58a7f d47296c65c1b2383 9f8d7e5efc1acc89 5e2a254ff4d22311
`.trim().split(/\s+/));

// Pre-existing same-notice and retry-notice rows discovered while completing the v0.62.0 baseline.
const releaseBaselineAdditions = new Set(`
2dcdfd45be512221 136c6c6186da52ba fb97bd9653ce278f 5a85c77e1824d3ca 542f437dffbc0c30
24b6f9e37a73901a cc81b0924aca3ca3 4972baf670b15a76 fd313c6124ecd127 4f43778d67e5b9dd
c22d6d8c466f2658 7aecb01db6a8a74e d2aea8b95ee27ef1 115e9bacee1bda66 49187e0a479c7546
5c7b300ae9022769 a703370a2750a9ef 5848338f1b117ce0 0d490fbcf771da06 c0aa52a92bf86cf4
66a2dfc8f686fd1c 6c33568ea29c5d46 57c5d1c177e99304 405c33f893c6ceac 0210e9136eb9df93
5175c05d5c26bd3e 8be38b5e887d24cd db55dccd6caaf045 2a521f68cb794f83 f2d14c2d87749592
0ee793322c9157dd 996a4c5be19cd406 e2c09877a32ea0e6 b0cc2ed23a20aae1 31ead4e87c1fdc86
3033583fd76b88cc c748ac0948369602 98fa27610cb1364b cb1754cdd1cd5f63 ce972301927a63ab
50438fd369dedfc2 67e6970529b1d823 366b0cf7bdf3a760 2ee2242a24c09811 aff7879c718e398d
317258cf275349e0 398c4363f76448a4 31c8bae3dafcae4f d65ed8753716c518 758bce2a5358e6c3
11a14a8faf7adbc6 40be76c5ee89baa4 09d17959efb19a7b 72bc588081c1f959 6d3bbf3b5dfbc7a3
ebc165c11f05a1cc c627a006bf2d865e 14f71ba1a590381d 34d80b4788b7386f 6fe54a1b38c1dba8
fda0a131943142ad 567c4a476529e3e1 af4dba554cc240f3 542bf8df4fc9aa44 af904d42f6884d33
093a0a32e1e817f2 514aa74dcaf70031 4d5e3503adaed78a 65774e2923273ca9 7a530819a4a75533
f8328e503de6c0bc f65bd8398424471b 8d7240102f6c0d2a 99557287202b3f70 3af7782b557798f7
ab1b2224dd6fe201 4ded0a9db6cd6457 5c7c539fe365a945 b7a57bc651896235 5be643fe8b8d78b6
37614aed5462ea7b 09f06ffed15e047d a5b1d18a662334ec ee5285af07bdd18a 0eb7e2a8919d475b
2ff63961b7599f41
`.trim().split(/\s+/));

export function cutoffFailureKey(row: KnownFailure) {
  const [screen, endpoint, outcome, mode, kind] = row;
  // The same three Model Items failures used to be classified by their generic error title.
  if (screen === 'log-knowledge-model' && endpoint === 'logKnowledge.items' && mode === 'endpoint' && kind === 'same-notice') {
    return JSON.stringify([screen, endpoint, outcome, mode, 'generic-error']);
  }
  return JSON.stringify(row);
}

export function isApprovedFailureKey(key: string) {
  return releaseFailureFingerprints.has(failureFingerprint(key)) || isReleaseBaselineAddition(key);
}

export function isReleaseBaselineAddition(key: string) {
  return releaseBaselineAdditions.has(failureFingerprint(key));
}

function failureFingerprint(key: string) {
  return createHash('sha256').update(key).digest('hex').slice(0, FINGERPRINT_HEX_LENGTH);
}
