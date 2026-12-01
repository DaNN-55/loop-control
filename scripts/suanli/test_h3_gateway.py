"""Offline HTTP gateway contract tests; never contact a live GPU instance."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
from types import SimpleNamespace
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch


KEY = 'a' * 64
TASK = '01234567-89ab-cdef-0123-456789abcdef'
IMAGE = 'data:image/png;base64,' + base64.b64encode(b'example image').decode()


def generation(*items, **options):
    return {'model': 'MiniMax-H3-Turbo', 'duration': 5, 'resolution': '768P', 'ratio': 'adaptive',
            'content': [{'type': 'text', 'text': 'Move the subject'}, *items], **options}


def image(role):
    return {'type': 'image_url', 'image_url': {'url': IMAGE}, 'role': role}


def inline(role, key, mime, data, **fields):
    return {'role': role, 'type': key, key: {'url': f'data:{mime};base64,' + base64.b64encode(data).decode()}, **fields}


class FakeComfy(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, payload):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(payload).encode())

    def do_POST(self):
        data = self.rfile.read(int(self.headers['Content-Length']))
        if self.path == '/upload/image':
            name = data.split(b'filename="', 1)[1].split(b'"', 1)[0].decode()
            self.server.uploads.append(name)
            self.reply({'name': name, 'subfolder': '', 'type': 'input'})
        elif self.path == '/prompt':
            self.server.graphs.append(json.loads(data)['prompt'])
            task_id = getattr(self.server, 'task_id', TASK)
            if hasattr(self.server, 'task_id'):
                self.server.queue['queue_running'].append([0, task_id])
            self.reply({'prompt_id': task_id, 'node_errors': {}})
        else:
            self.send_error(404)

    def do_GET(self):
        if self.path == '/system_stats':
            self.reply(self.server.stats)
        elif self.path == '/queue':
            if self.server.queue is None:
                # Simulate Comfy closing the socket with an incomplete response.
                self.send_response(200)
                self.send_header('Content-Length', '500')
                self.end_headers()
                self.wfile.write(b'{')
            else:
                self.reply(self.server.queue)
        elif self.path == '/history/' + getattr(self.server, 'task_id', TASK):
            task_id = getattr(self.server, 'task_id', TASK)
            prefix = self.server.graphs[-1]['92']['inputs']['filename_prefix']
            self.reply({task_id: {'status':  {'status_str': 'success'}, 'outputs': {'92': {'videos': [
                {'type': 'output', 'filename': prefix + '_00001_.mp4'}]}}}})
        elif self.path.startswith('/view?'):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(self.server.video)
        else:
            self.send_error(404)


class GatewayContractTest(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.input, self.output, self.data = (Path(temp) / name for name in ('input', 'output', 'data'))
        self.input.mkdir()
        self.output.mkdir()
        self.cgroup = Path(temp) / 'cgroup'
        self.cgroup.mkdir()
        (self.cgroup / 'memory.max').write_text('max')
        self.comfy = self.start_server(ThreadingHTTPServer, FakeComfy)
        self.comfy.uploads, self.comfy.graphs = [], []
        self.comfy.queue = {'queue_running': [], 'queue_pending': []}
        self.comfy.stats = {'devices': [{'type': 'cuda', 'vram_total': 32 * 1024**3, 'vram_free': 0}]}
        self.gateway, self.server = self.start_gateway()

    def start_gateway(self, comfy=None, **config):
        spec = importlib.util.spec_from_file_location('h3_gateway', Path(__file__).with_name('h3-gateway.py'))
        gateway = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, {'LOOP_H3_API_KEY': KEY, 'LOOP_H3_DATA': str(self.data),
                                     'LOOP_H3_COMFY_INPUT': str(self.input), 'LOOP_H3_COMFY_OUTPUT': str(self.output),
                                     'LOOP_H3_MIN_DISK_MIB': '32', 'LOOP_H3_MIN_FREE_INODES': '16',
                                     'LOOP_H3_CGROUP_DIR': str(self.cgroup), 'LOOP_H3_MIN_CGROUP_MEMORY_MIB': '2048',
                                     **config}):
            spec.loader.exec_module(gateway)
        gateway.COMFY = 'http://127.0.0.1:' + str((comfy or self.comfy).server_port)
        return gateway, self.start_server(gateway.GatewayServer, gateway.Gateway)

    def start_server(self, kind, handler):
        server = self.enterContext(kind(('127.0.0.1', 0), handler))
        threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True).start()
        self.addCleanup(server.shutdown)
        return server

    def call(self, body=None, path='/v2/video_generation', key=KEY, binary=False, server=None):
        data = None if body is None else json.dumps(body).encode()
        request = Request(f'http://127.0.0.1:{(server or self.server).server_port}{path}', data=data,
                          headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        try:
            response = urlopen(request, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            return response.status, response.read() if binary else json.load(response)

    def test_three_gateways_keep_admission_receipts_and_replacement_separate(self):
        from concurrent.futures import ThreadPoolExecutor

        def instance(label, key):
            comfy = self.start_server(ThreadingHTTPServer, FakeComfy)
            comfy.uploads, comfy.graphs = [], []
            comfy.stats = self.comfy.stats
            comfy.queue = {'queue_running': [], 'queue_pending': []}
            comfy.task_id = '01234567-89ab-cdef-0123-456789abcde' + label
            _, server = self.start_gateway(comfy, LOOP_H3_API_KEY=key,
                                           LOOP_H3_DATA=str(self.data.parent / ('data-' + label)))
            return server, comfy, key

        nodes = [instance(label, label * 64) for label in 'abc']
        health = '/v2/query/video_generation?page_num=1&page_size=1&admission=1'
        query = '/v2/query/video_generation/'
        self.assertEqual(self.call(path=health, server=nodes[0][0], key=nodes[1][2])[0], 401)

        def submit(node):
            server, _, key = node
            return self.call(generation(image('first_frame')), server=server, key=key)

        # Six requests across three independent connections: exactly one enters each queue.
        with ThreadPoolExecutor(max_workers=6) as workers:
            outcomes = list(workers.map(submit, nodes + nodes))
        for i, (server, comfy, key) in enumerate(nodes):
            self.assertEqual(sorted([outcomes[i][0], outcomes[i+3][0]]), [202, 429])
            self.assertEqual((len(comfy.uploads), len(comfy.graphs)), (1, 1))
            self.assertEqual(self.call(path=query + comfy.task_id, server=server, key=key),
                             (200, {'task': {'status': 'succeeded'}}))
            self.assertEqual(self.call(path=query + nodes[(i+1)%3][1].task_id, server=server, key=key),
                             (404, {'message': 'Saved task is missing from this instance'}))

        # Replace A with the same credential but an empty node-local store. GET never submits.
        replacement, fresh_comfy, key = instance('d', nodes[0][2])
        self.assertEqual(self.call(path=query + nodes[0][1].task_id, server=replacement, key=key)[0], 404)
        self.assertEqual((fresh_comfy.uploads, fresh_comfy.graphs), ([], []))
        self.assertEqual([len(node[1].graphs) for node in nodes], [1, 1, 1])

    def test_busy_queue_rejects_before_upload_or_prompt(self):
        for queue in ('queue_running', 'queue_pending'):
            with self.subTest(queue=queue):
                self.comfy.queue[queue] = [[0, TASK]]
                status, body = self.call(generation(image('first_frame')))
                self.assertEqual((status, body.get('code')), (429, 'H3_BUSY'))
                self.assertEqual((self.comfy.uploads, self.comfy.graphs), ([], []))
                self.comfy.queue[queue] = []

    def test_unreadable_queue_is_a_definite_pre_submit_rejection(self):
        for queue in (None, {'queue_running': []}, {'queue_running': [], 'queue_pending': {}}):
            with self.subTest(queue=queue):
                self.comfy.queue = queue
                status, body = self.call(generation(image('first_frame')))
                self.assertEqual((status, body.get('code')), (409, 'H3_QUEUE_UNAVAILABLE'))
                self.assertEqual((self.comfy.uploads, self.comfy.graphs), ([], []))

    def test_cuda_total_must_be_usable_but_warm_cache_is_allowed(self):
        for devices, code in (([{'type': 'cpu'}], 'H3_GPU_UNAVAILABLE'),
                              ([{'type': 'cuda', 'vram_total': 0}], 'H3_GPU_UNAVAILABLE'),
                              ([{'type': 'cuda', 'vram_total': 1024, 'vram_free': 2048}], 'H3_GPU_UNAVAILABLE'),
                              (None, 'H3_GPU_STATS_UNAVAILABLE')):
            with self.subTest(devices=devices):
                self.comfy.stats = {'devices': devices}
                status, body = self.call(generation(image('first_frame')))
                self.assertEqual((status, body.get('code')), (409, code))
                self.assertEqual((self.comfy.uploads, self.comfy.graphs), ([], []))
        self.comfy.stats = {'devices': [{'type': 'cuda', 'vram_total': 32 * 1024**3, 'vram_free': 0}]}
        self.assertEqual(self.call(generation(image('first_frame'))), (202, {'task_id': TASK}))

    def test_cgroup_memory_pressure_rejects_before_upload_or_prompt(self):
        limit = self.cgroup / 'memory.max'
        limit.write_text(str(8 * 1024**3))
        (self.cgroup / 'memory.current').write_text(str(7 * 1024**3))
        status, body = self.call(generation(image('first_frame')))
        self.assertEqual((status, body.get('code')), (409, 'H3_CGROUP_MEMORY_LOW'))
        self.assertEqual((self.comfy.uploads, self.comfy.graphs), ([], []))
        limit.write_text('max')
        self.assertEqual(self.call(generation(image('first_frame'))), (202, {'task_id': TASK}))

    def test_low_disk_bytes_or_inodes_reject_on_each_storage_path(self):
        health = '/v2/query/video_generation?page_num=1&page_size=1'
        healthy = dict(f_frsize=4096, f_bavail=65536, f_files=32768, f_favail=1024)
        for name, storage in (('input', self.input), ('output', self.output), ('data', self.data)):
            for scarce, code in (('f_bavail', 'H3_DISK_BYTES_LOW'), ('f_favail', 'H3_DISK_INODES_LOW')):
                with self.subTest(storage=name, scarce=scarce):
                    def statvfs(path):
                        counts = dict(healthy)
                        if Path(path) == storage.resolve():
                            counts[scarce] = 1
                        return SimpleNamespace(**counts)

                    with patch('os.statvfs', side_effect=statvfs):
                        status, body = self.call(generation(image('first_frame')))
                        self.assertEqual((status, body.get('code')), (409, code))
                        self.assertEqual(body.get('storage'), name)
                        self.assertEqual(self.call(path=health), (200, {'items': [], 'h3_gateway_version': 2}))
                    self.assertEqual((self.comfy.uploads, self.comfy.graphs), ([], []))

    def test_opt_in_admission_probe_is_authenticated_and_read_only(self):
        path = '/v2/query/video_generation?page_num=1&page_size=1&admission=1'
        self.assertEqual(self.call(path=path, key='wrong')[0], 401)
        status, body = self.call(path=path)
        self.assertEqual(status, 200)
        self.assertIs(body['admission']['ready'], True)
        self.assertEqual(body['admission']['cgroup_memory'], 'unlimited')
        self.comfy.queue['queue_running'].append([0, TASK])
        status, body = self.call(path=path)
        self.assertEqual(status, 200)
        self.assertIs(body['admission']['ready'], False)
        self.assertEqual(body['admission']['code'], 'H3_BUSY')
        self.assertEqual((self.comfy.uploads, self.comfy.graphs), ([], []))

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'requires local ffmpeg and ffprobe')
    def test_advanced_and_legacy_receipts_result_and_health(self):
        self.comfy.video = subprocess.check_output(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:r=24',
                                                    '-f', 'lavfi', '-i', 'sine=f=440', '-t', '5.17', '-c:v', 'libx264',
                                                    '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-'])
        health = '/v2/query/video_generation?page_num=1&page_size=1'
        self.assertEqual(self.call(path=health), (200, {'items': [], 'h3_gateway_version': 2}))
        self.assertEqual(self.call(path=health, key='wrong')[0], 401)
        result = '/v2/query/video_generation/' + TASK + '/result'
        status, _ = self.call(generation(image('last_frame'), h3_settings={'fps': 30, 'includeAudio': False, 'frames': 124}))
        self.assertEqual(status, 202)
        status, bytes_ = self.call(path=result, binary=True)
        self.assertEqual(status, 200)
        advanced = self.probe_result(bytes_)
        self.assertEqual([(s['codec_type'], s['avg_frame_rate']) for s in advanced['streams']], [('video', '30/1')])
        self.assertGreater(float(advanced['format']['duration']), 5.1)
        store = self.gateway.DATA
        (store / (TASK + '.mp4')).unlink()
        (store / (TASK + '.job')).write_text(self.comfy.graphs[-1]['92']['inputs']['filename_prefix'])
        status, bytes_ = self.call(path=result, binary=True)
        self.assertEqual(status, 200)
        legacy = self.probe_result(bytes_)
        self.assertEqual([s['codec_type'] for s in legacy['streams']], ['video', 'audio'])
        self.assertAlmostEqual(float(legacy['format']['duration']), 5, places=2)

    def probe_result(self, payload):
        with tempfile.NamedTemporaryFile(suffix='.mp4') as output:
            output.write(payload)
            output.flush()
            return json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_format', '-show_streams',
                                                        '-of', 'json', output.name]))

    def test_invalid_inputs_stop_before_upload_or_generation(self):
        no_remote = {'type': 'video_url', 'role': 'reference_video', 'video_url': {'url': 'https://example.invalid/clip'}}
        bad_audio = inline('reference_video', 'video_url', 'video/mp4', b'not a video')
        cases = [generation(image('last_frame'), image('reference_image')),
                 generation(image('first_frame'), image('first_frame')),
                 generation(image('first_frame'), h3_settings={'frames': 125}),
                 generation(h3_settings={'seed': True}), generation(h3_settings={'width': 2048, 'height': 2048}),
                 generation(image('first_frame'), h3_settings={'unsafe': 'do not echo'}),
                 generation(no_remote), generation(bad_audio)]
        for case in cases:
            with self.subTest(case=case):
                status, data = self.call(case)
                self.assertEqual(status, 400)
                self.assertNotIn('do not echo', data['message'])
        self.assertEqual(self.comfy.uploads, [])
        self.assertEqual(self.comfy.graphs, [])

    def test_text_only_and_explicit_random_have_no_input_file(self):
        status, _ = self.call(generation(duration=4, h3_settings={'seed': None}))
        self.assertEqual(status, 202)
        graph = self.comfy.graphs[0]
        self.assertEqual(graph['104']['inputs']['length'], 107)
        self.assertNotIn('first_frame', graph['104']['inputs'])
        self.assertNotIn('last_frame', graph['104']['inputs'])
        self.assertEqual(self.comfy.uploads, [])

    def test_reference_image_uses_ref_weights_and_autogrow_slot(self):
        status, _ = self.call(generation(image('reference_image'), image('reference_image'),
                                          h3_settings={'referenceImageSize': 'max'}))
        self.assertEqual(status, 202)
        graph = self.comfy.graphs[0]
        self.assertEqual(graph['104']['class_type'], 'MiniMaxH3ReferenceToVideo')
        self.assertEqual(graph['104']['inputs']['ref_image_size'], 'max')
        self.assertIn('ref2va', graph['6']['inputs']['unet_name'])
        self.assertIn('ref2v', graph['121']['inputs']['lora_name'])
        for index, filename in enumerate(self.comfy.uploads):
            slot = graph['104']['inputs'][f'ref_images.ref_image_{index}']
            self.assertEqual(graph[slot[0]]['inputs']['image'], filename)

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'requires local ffmpeg and ffprobe')
    def test_reference_video_audio_uses_matching_autogrow_slot(self):
        media = subprocess.check_output(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:r=30',
                                         '-f', 'lavfi', '-i', 'sine=f=440', '-t', '2.1', '-c:v', 'libx264',
                                         '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-'])
        audio = subprocess.check_output(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440',
                                         '-t', '2.1', '-f', 'wav', '-'])
        status, receipt = self.call(generation(inline('reference_video', 'video_url', 'video/mp4', media),
                                               inline('reference_video', 'video_url', 'video/mp4', media,
                                                      include_source_audio=True),
                                               inline('reference_audio', 'audio_url', 'audio/wav', audio)))
        self.assertEqual((status, receipt), (202, {'task_id': TASK}))
        graph = self.comfy.graphs[0]
        settings = graph['104']['inputs']
        for index in range(2):
            component, slot = settings[f'ref_videos.ref_video_{index}']
            self.assertEqual(slot, 0)
            self.assertEqual(graph[component]['class_type'], 'GetVideoComponents')
            loader = graph[component]['inputs']['video'][0]
            self.assertEqual(graph[loader]['class_type'], 'LoadVideo')
        self.assertNotIn('ref_video_audios.ref_video_audio_0', settings)
        self.assertEqual(settings['ref_video_audios.ref_video_audio_1'], [component, 1])
        self.assertEqual(graph[settings['ref_audios.ref_audio_0'][0]]['class_type'], 'LoadAudio')

    def test_legacy_single_frame_and_expanded_tail_with_controls(self):
        status, response = self.call(generation(image('first_frame')))
        self.assertEqual((status, response), (202, {'task_id': TASK}))
        graph = self.comfy.graphs[0]
        self.assertEqual((graph['104']['inputs']['width'], graph['104']['inputs']['height'],
                          graph['104']['inputs']['length'], graph['91']['inputs']['fps']), (768, 1344, 124, 24))
        status, response = self.call(generation(image('first_frame'), image('last_frame'), duration=6,
                                               h3_settings={'width': 1344, 'height': 768, 'seed': 0,
                                                            'steps': 8, 'fps': 30, 'includeAudio': False}))
        self.assertEqual((status, response), (202, {'task_id': TASK}))
        graph = self.comfy.graphs[1]
        self.assertEqual((graph['104']['inputs']['width'], graph['104']['inputs']['height'],
                          graph['104']['inputs']['length'], graph['91']['inputs']['fps']), (1344, 768, 158, 24))
        self.assertEqual(graph['15']['inputs']['noise_seed'], 0)
        self.assertEqual(graph['9']['inputs']['steps'], 8)
        self.assertNotEqual(graph['104']['inputs']['first_frame'], graph['104']['inputs']['last_frame'])
        self.assertNotIn('audio', graph['91']['inputs'])


if __name__ == '__main__':
    unittest.main()
