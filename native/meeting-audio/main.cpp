// Process-loopback activation follows Microsoft's ApplicationLoopback sample (MIT).
// See THIRD_PARTY_LICENSE.txt. No sockets, drivers, elevation, or microphone APIs.
#define NOMINMAX
#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <audiopolicy.h>
#include <tlhelp32.h>
#include <wrl.h>
#include <wrl/implements.h>
#include <propvarutil.h>
#include <fcntl.h>
#include <io.h>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <iostream>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include <cstdint>
#include <algorithm>
using namespace Microsoft::WRL;

static void check(HRESULT hr) { if (FAILED(hr)) throw hr; }
struct Handle {
    HANDLE value;
    explicit Handle(HANDLE h) : value(h) { if (!h || h == INVALID_HANDLE_VALUE) throw HRESULT_FROM_WIN32(GetLastError()); }
    ~Handle() { CloseHandle(value); }
    Handle(const Handle&) = delete;
};
static uint64_t qpc100ns() {
    LARGE_INTEGER now, frequency; QueryPerformanceCounter(&now); QueryPerformanceFrequency(&frequency);
    return uint64_t((long double)now.QuadPart * 10000000 / frequency.QuadPart);
}
static std::string utf8(const std::wstring& s) {
    int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), int(s.size()), nullptr, 0, nullptr, nullptr);
    std::string result(n, 0); WideCharToMultiByte(CP_UTF8, 0, s.data(), int(s.size()), result.data(), n, nullptr, nullptr); return result;
}
static std::string json(const std::wstring& s) {
    std::string r = "\"";
    for (unsigned char c : utf8(s)) { if (c == '"' || c == '\\') { r += '\\'; r += c; } else if (c >= 32) r += c; }
    return r + "\"";
}
struct Process { DWORD pid, parent; std::wstring name, title; uint64_t created = 0; bool active = false; };
static BOOL CALLBACK windowTitle(HWND window, LPARAM context) {
    if (!IsWindowVisible(window)) return TRUE;
    DWORD pid; GetWindowThreadProcessId(window, &pid);
    auto& processes = *reinterpret_cast<std::map<DWORD, Process>*>(context);
    auto item = processes.find(pid);
    if (item == processes.end()) return TRUE;
    wchar_t title[1024] = {}; GetWindowTextW(window, title, 1024);
    if (wcslen(title) > item->second.title.size()) item->second.title = title;
    return TRUE;
}
static void listProcesses() {
    std::map<DWORD, Process> processes;
    Handle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
    PROCESSENTRY32W entry = {}; entry.dwSize = sizeof(entry);
    if (Process32FirstW(snapshot.value, &entry)) do {
        Process p{entry.th32ProcessID, entry.th32ParentProcessID, entry.szExeFile};
        HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, p.pid);
        if (process) { FILETIME c, e, k, u; if (GetProcessTimes(process, &c, &e, &k, &u)) p.created = (uint64_t(c.dwHighDateTime) << 32) | c.dwLowDateTime; CloseHandle(process); }
        processes.emplace(p.pid, p);
    } while (Process32NextW(snapshot.value, &entry));
    EnumWindows(windowTitle, reinterpret_cast<LPARAM>(&processes));
    ComPtr<IMMDeviceEnumerator> enumerator;
    check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator)));
    ComPtr<IMMDeviceCollection> endpoints; check(enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &endpoints));
    UINT count = 0; check(endpoints->GetCount(&count));
    for (UINT i = 0; i < count; ++i) {
        ComPtr<IMMDevice> endpoint; ComPtr<IAudioSessionManager2> manager; ComPtr<IAudioSessionEnumerator> sessions;
        if (FAILED(endpoints->Item(i, &endpoint)) || FAILED(endpoint->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr, &manager)) || FAILED(manager->GetSessionEnumerator(&sessions))) continue;
        int n = 0; sessions->GetCount(&n);
        for (int j = 0; j < n; ++j) {
            ComPtr<IAudioSessionControl> control; ComPtr<IAudioSessionControl2> control2; DWORD pid = 0; AudioSessionState state;
            if (SUCCEEDED(sessions->GetSession(j, &control)) && SUCCEEDED(control.As(&control2)) && SUCCEEDED(control2->GetProcessId(&pid)) && SUCCEEDED(control->GetState(&state)) && state == AudioSessionStateActive && processes.count(pid)) processes[pid].active = true;
        }
    }
    std::cout << "["; bool first = true;
    for (const auto& pair : processes) {
        const auto& p = pair.second;
        // Only return supported families. Keep their children for ancestry/session matching.
        std::wstring name = p.name; std::transform(name.begin(), name.end(), name.begin(), towlower);
        if (name != L"ms-teams.exe" && name != L"teams.exe" && name != L"zoom.exe" && name != L"chrome.exe" && name != L"msedge.exe" && name != L"brave.exe") continue;
        if (!first) std::cout << ","; first = false;
        std::cout << "{\"pid\":" << p.pid << ",\"parent\":" << p.parent << ",\"created\":\"" << p.created << "\",\"name\":" << json(name) << ",\"title\":" << json(p.title) << ",\"active\":" << (p.active ? "true" : "false") << "}";
    }
    std::cout << "]\n";
}

class Activation final : public RuntimeClass<RuntimeClassFlags<ClassicCom>, IActivateAudioInterfaceCompletionHandler, FtmBase> {
public:
    Handle done{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    AUDIOCLIENT_ACTIVATION_PARAMS params{};
    STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation*) override { SetEvent(done.value); return S_OK; }
};
#pragma pack(push, 1)
struct PacketHeader { uint32_t magic = 0x31415856; uint32_t bytes; uint64_t position; uint64_t qpc; uint32_t flags; uint32_t reserved = 0; };
#pragma pack(pop)
struct Packet { PacketHeader header; std::vector<BYTE> data; };
static std::atomic<bool> stopping{false};
static std::mutex queueMutex, statusMutex;
static std::condition_variable available;
static std::deque<Packet> packets;
static size_t queuedBytes = 0;
static void status(const std::string& line) { std::lock_guard<std::mutex> lock(statusMutex); std::cerr << line << std::endl; }

static void capture(DWORD pid, uint64_t expectedCreated) {
    Handle target(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
    if (expectedCreated) {
        FILETIME c, e, k, u;
        if (!GetProcessTimes(target.value, &c, &e, &k, &u) || ((uint64_t(c.dwHighDateTime) << 32) | c.dwLowDateTime) != expectedCreated) throw E_ACCESSDENIED;
    }
    Handle event(CreateEventW(nullptr, FALSE, FALSE, nullptr));
    auto completion = Make<Activation>();
    completion->params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    completion->params.ProcessLoopbackParams.TargetProcessId = pid;
    completion->params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT params{}; params.vt = VT_BLOB; params.blob.cbSize = sizeof(completion->params); params.blob.pBlobData = reinterpret_cast<BYTE*>(&completion->params);
    ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
    check(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &params, completion.Get(), &operation));
    if (WaitForSingleObject(completion->done.value, 5000) != WAIT_OBJECT_0) throw HRESULT_FROM_WIN32(WAIT_TIMEOUT);
    HRESULT result; ComPtr<IUnknown> unknown; check(operation->GetActivateResult(&result, &unknown)); check(result);
    ComPtr<IAudioClient> client; check(unknown.As(&client));
    WAVEFORMATEX format{WAVE_FORMAT_PCM, 2, 48000, 192000, 4, 16, 0};
    check(client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 0, 0, &format, nullptr));
    check(client->SetEventHandle(event.value));
    ComPtr<IAudioCaptureClient> reader; check(client->GetService(IID_PPV_ARGS(&reader)));
    check(client->Start());
    status("{\"type\":\"ready\",\"protocol\":1,\"rate\":48000,\"channels\":2,\"bits\":16}");
    uint64_t heartbeat = GetTickCount64();
    uint64_t capturedFrames = 0;
    try {
        while (!stopping) {
            if (GetTickCount64() - heartbeat > 2000) { heartbeat = GetTickCount64(); status("{\"type\":\"heartbeat\"}"); }
            if (WaitForSingleObject(target.value, 0) == WAIT_OBJECT_0) { status("{\"type\":\"target-exited\"}"); break; }
            if (WaitForSingleObject(event.value, 25) == WAIT_FAILED) throw HRESULT_FROM_WIN32(GetLastError());
            for (int drained = 0; drained < 128 && !stopping; ++drained) {
                UINT32 frames; check(reader->GetNextPacketSize(&frames)); if (!frames) break;
                BYTE* data; DWORD flags; UINT64 qpc;
                check(reader->GetBuffer(&data, &frames, &flags, nullptr, &qpc));
                // The process-loopback virtual client can return zero for every
                // device position. Count actual drained frames instead; QPC is
                // still WASAPI's acquisition timestamp. Advance before queue
                // drops so the consumer can preserve any missing interval.
                Packet p; p.header = {0x31415856, frames * 4, capturedFrames, qpc, flags, 0};
                capturedFrames += frames;
                try {
                    if (!frames || frames > 48000 || (!(flags & AUDCLNT_BUFFERFLAGS_SILENT) && !data)) throw E_UNEXPECTED;
                    p.data.resize(p.header.bytes, 0);
                    if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT)) memcpy(p.data.data(), data, p.data.size());
                } catch (...) { reader->ReleaseBuffer(frames); throw; }
                check(reader->ReleaseBuffer(frames));
                // The audio thread never waits on stdout, disk, Electron, or inference.
                std::unique_lock<std::mutex> lock(queueMutex, std::try_to_lock);
                if (!lock.owns_lock()) continue; // Device position exposes the loss downstream.
                while (!packets.empty() && (packets.size() >= 64 || queuedBytes + p.data.size() > 384000)) { queuedBytes -= packets.front().data.size(); packets.pop_front(); }
                queuedBytes += p.data.size(); packets.push_back(std::move(p)); available.notify_one();
            }
        }
    } catch (...) { client->Stop(); throw; }
    client->Stop();
}
int wmain(int argc, wchar_t** argv) {
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
    if (argc == 2 && std::wstring(argv[1]) == L"--list") {
        try { listProcesses(); CoUninitialize(); return 0; } catch (...) { CoUninitialize(); return 1; }
    }
    if (argc == 2 && std::wstring(argv[1]) == L"--version") { std::cout << "vinxa-meeting-audio 1.0.0 protocol=1\n"; CoUninitialize(); return 0; }
    wchar_t* end = nullptr;
    unsigned long pid = (argc == 3 || argc == 5) && std::wstring(argv[1]) == L"--pid" && argv[2][0] >= L'1' && argv[2][0] <= L'9' ? wcstoul(argv[2], &end, 10) : 0;
    if (!pid || !end || *end) { CoUninitialize(); return 2; }
    uint64_t expectedCreated = 0;
    if (argc == 5) {
        if (std::wstring(argv[3]) != L"--created") { CoUninitialize(); return 2; }
        expectedCreated = _wcstoui64(argv[4], &end, 10);
        if (!expectedCreated || !end || *end) { CoUninitialize(); return 2; }
    }
    _setmode(_fileno(stdout), _O_BINARY);
    std::thread commands([] {
        std::string command;
        while (std::getline(std::cin, command)) {
            if (command == "clock") status("{\"type\":\"clock\",\"qpc\":" + std::to_string(qpc100ns()) + "}");
            if (command == "stop") break;
        }
        stopping = true; available.notify_all();
    });
    commands.detach(); // Process exit closes stdin; this thread owns no audio resources.
    std::thread writer([] {
        for (;;) {
            Packet packet;
            { std::unique_lock<std::mutex> lock(queueMutex); available.wait(lock, [] { return stopping || !packets.empty(); });
              if (packets.empty()) break;
              packet = std::move(packets.front()); queuedBytes -= packet.data.size(); packets.pop_front(); }
            std::cout.write(reinterpret_cast<const char*>(&packet.header), sizeof(packet.header));
            std::cout.write(reinterpret_cast<const char*>(packet.data.data()), packet.data.size()); std::cout.flush();
            if (!std::cout) { stopping = true; break; }
        }
    });
    int exitCode = 0;
    try { capture(pid, expectedCreated); } catch (HRESULT hr) { status("{\"type\":\"error\",\"hresult\":" + std::to_string(uint32_t(hr)) + "}"); exitCode = 1; }
    catch (...) { status("{\"type\":\"error\"}"); exitCode = 1; }
    stopping = true; available.notify_all(); writer.join(); CoUninitialize(); return exitCode;
}
