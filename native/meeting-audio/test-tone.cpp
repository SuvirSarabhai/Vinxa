// Audible synthetic source used only by scripts/test-meeting-audio.cjs; never packaged.
#define NOMINMAX
#include <windows.h>
#include <mmsystem.h>
#include <vector>
#include <cmath>
#include <cstdlib>
int main(int argc, char** argv) {
    if (argc != 2) return 2;
    const double frequency = atof(argv[1]);
    if (frequency < 100 || frequency > 5000) return 2;
    WAVEFORMATEX format{WAVE_FORMAT_PCM, 1, 48000, 96000, 2, 16, 0};
    HWAVEOUT device;
    if (waveOutOpen(&device, WAVE_MAPPER, &format, 0, 0, CALLBACK_NULL) != MMSYSERR_NOERROR) return 1;
    std::vector<short> data(48000 * 12);
    for (size_t i = 0; i < data.size(); ++i) data[i] = short(3000 * sin(6.283185307179586 * frequency * i / 48000));
    WAVEHDR header{}; header.lpData = reinterpret_cast<char*>(data.data()); header.dwBufferLength = DWORD(data.size() * 2);
    if (waveOutPrepareHeader(device, &header, sizeof(header)) != MMSYSERR_NOERROR || waveOutWrite(device, &header, sizeof(header)) != MMSYSERR_NOERROR) return 1;
    while (!(header.dwFlags & WHDR_DONE)) Sleep(25);
    waveOutUnprepareHeader(device, &header, sizeof(header)); waveOutClose(device); return 0;
}
