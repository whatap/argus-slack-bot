"""배포 YAML의 셸 단계만 시험한다. 임시 폴더와 가짜 AWS만 쓴다. (Python 3 + PyYAML)"""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
DOC = (ROOT / '.github/workflows/deploy-prod.yml').read_text()
JOB = yaml.safe_load(DOC)['jobs']['deploy']
STEPS = JOB['steps']
FIXTURE = dict(AWS_REGION='us-east-2', AWS_ROLE_ARN='arn:aws:iam::123456789012:role/fixture-private',
               INSTANCE_ID='i-0123456789abcdef0', S3_BUCKET='fixture-private-bucket', S3_PREFIX='fixture-private-prefix')


def script(prefix):
    steps = [s for s in STEPS if s.get('name', '').startswith(prefix)]
    assert len(steps) == 1, prefix
    return steps[0]['run']


class WorkflowTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR'))
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.out = self.base / 'out'
        self.out.mkdir()
        self.output = self.base / 'output'
        self.summary = self.base / 'summary'
        self.env = dict(FIXTURE, HOME=temp.name, PATH=temp.name + ':/usr/bin:/bin', GITHUB_SHA='f'*40,
                        GITHUB_RUN_ID='123', GITHUB_OUTPUT=str(self.output), GITHUB_STEP_SUMMARY=str(self.summary),
                        ACTION='deploy', ARCH='arm64', RESULT='success', GITHUB_REF='refs/heads/main')
        # 격리된 폴더에서 셸 조각만 실행한다. 자격 증명 액션과 SSM은 호출하지 않는다.
        self.shim('aws', 'echo fixture-private; echo "fixture-private $*" >&2; exit "${FAIL_UPLOAD:-0}"')
        if not shutil.which('sha256sum', path=self.env['PATH']):
            self.shim('sha256sum', 'exec shasum -a 256 "$@"')
        self.shim('deploy/ssm-run.sh', 'printf "%s\\n" "$STUB_OUTPUT"; exit "${STUB_RC:-0}"')
        self.bundle = self.out / ('argus-slack-bot-' + self.env['GITHUB_SHA'][:12] + '-linux-arm64.tar.gz')
        self.bundle.write_bytes(b'rehearsal')
        self.digest = hashlib.sha256(self.bundle.read_bytes()).hexdigest()
        (self.out / (self.bundle.name + '.sha256')).write_text(self.digest + '  ' + self.bundle.name + '\n')

    def shim(self, path, content):
        f = self.base / path
        f.parent.mkdir(exist_ok=True)
        f.write_text('#!/bin/bash\n' + content + '\n')
        f.chmod(0o755)

    def run_step(self, prefix, success=True, **kwargs):
        p = subprocess.run(['/bin/bash', '-eo', 'pipefail', '-c', script(prefix)],
                           cwd=self.base, env={**self.env, **kwargs}, capture_output=True, text=True, timeout=10)
        self.assertEqual(p.returncode == 0, success, prefix)
        visible = p.stdout + p.stderr
        for path in (self.output, self.summary):
            if path.exists():
                visible += path.read_text()
        for forbidden in (*FIXTURE.values(), 'fixture-private', '123456789012', 's3://'):
            self.assertNotIn(forbidden, visible)

    def test_production_boundary(self):
        self.assertEqual(JOB['environment'], 'production')
        self.assertTrue(any(s.get('if') == "github.ref != 'refs/heads/main'" and 'exit 1' in s.get('run','') for s in STEPS))
        self.assertNotIn('get-caller-identity', DOC)
        self.assertNotIn('vars.', DOC)
        self.assertTrue(set(FIXTURE).isdisjoint(JOB.get('env', {})))
        auth = next(i for i,s in enumerate(STEPS) if s.get('uses','').startswith('aws-actions/configure-aws-credentials@'))
        settings = STEPS[auth]['with']
        self.assertIs(settings.get('mask-aws-account-id'), True)
        self.assertEqual(settings['role-to-assume'], '${{ secrets.AWS_ROLE_ARN }}')
        self.assertEqual(settings['aws-region'], '${{ secrets.AWS_REGION }}')
        check = next(i for i,s in enumerate(STEPS) if s.get('name','').startswith('Check production'))
        self.assertLess(check, auth)
        for key in FIXTURE:
            self.assertEqual(STEPS[check]['env'][key], '${{ secrets.' + key + ' }}')
        for step in STEPS:
            if 'deploy/ssm-run.sh' in step.get('run',''):
                self.assertEqual(step['env']['INSTANCE_ID'], '${{ secrets.INSTANCE_ID }}')
                self.assertEqual(step['env']['AWS_REGION'], '${{ secrets.AWS_REGION }}')
            if 's3 cp' in step.get('run','') or 'ssm-run.sh deploy' in step.get('run',''):
                for key in ['S3_PREFIX','S3_BUCKET']:
                    self.assertEqual(step['env'][key], '${{ secrets.' + key + ' }}')

    def test_inputs(self):
        self.run_step('Check production')
        for key in FIXTURE:
            for bad in ('', FIXTURE[key] + '\nfixture-private'):
                with self.subTest(key=key):
                    self.run_step('Check production', False, **{key:bad})

    def test_upload(self):
        self.run_step('Upload bundle')
        values = dict(l.split('=',1) for l in self.output.read_text().splitlines())
        self.assertEqual(set(values), {'release', 'sha'})
        self.assertEqual(values['sha'], self.digest)
        self.assertRegex(values['release'], r'^[0-9]{14}-f{12}$')
        self.output.unlink()
        self.run_step('Upload bundle', False, FAIL_UPLOAD='1')
        self.assertFalse(self.output.exists())
        self.bundle.write_bytes(b'changed')
        self.run_step('Upload bundle', False)
        self.assertFalse(self.output.exists())

    def test_wrong_arch(self):
        self.run_step('Upload bundle', False, ARCH='x64')

    def test_result(self):
        rel = '20260101010101-ffffffffffff'
        args = dict(RELEASE=rel, SHA=self.digest)
        marker = f'DEPLOY-OK release={rel} previous=none node=v22.2.0'
        self.run_step('Install on instance', STUB_OUTPUT=marker, **args)
        self.run_step('Install on instance', False, STUB_OUTPUT=marker, STUB_RC='1', **args)
        self.run_step('Install on instance', False, STUB_OUTPUT=marker.replace('ffffffffffff','aaaaaaaaaaaa'), **args)
        self.run_step('Rollback', ACTION='rollback', STUB_OUTPUT=f'ROLLBACK-OK release={rel} from={rel}')
        self.run_step('Rollback', False, ACTION='rollback', STUB_OUTPUT='ROLLBACK-FAILED')
        self.run_step('Preflight', STUB_OUTPUT='ARCH=arm64\nSTATUS-OK')
        self.run_step('Preflight', False, STUB_OUTPUT='ARCH=bogus\nSTATUS-OK')

    def test_summary(self):
        for name in ['status','rollback','deploy']:
            (self.base/(name + '.log')).write_text('CURRENT=fixture-private\nDEPLOY-OK fixture-private\n')
        for action in ['status','deploy','rollback']:
            for result in ['success','failure','cancelled']:
                self.run_step('Summary', ACTION=action, RESULT=result)
                self.assertIn(action, self.summary.read_text())
                self.assertIn(result, self.summary.read_text())


if __name__ == '__main__':
    unittest.main()
