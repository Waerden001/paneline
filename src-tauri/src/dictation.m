// One short, user-initiated on-device transcription. State changes run on the
// main queue. Audio buffers are never written to a file or sent to a server.
#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>

typedef void (*PLReply)(void *, const char *, const char *);
@interface PLDictation : NSObject
@property(nonatomic) void *context;
@property(nonatomic) PLReply reply;
@property(nonatomic,strong) AVAudioEngine *engine;
@property(nonatomic,strong) SFSpeechRecognizer *recognizer;
@property(nonatomic,strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic,strong) SFSpeechRecognitionTask *task;
@property(nonatomic,copy) NSString *partial;
@property(nonatomic) BOOL tapping;
@property(nonatomic) BOOL finishing;
@end

static PLDictation *active;
@implementation PLDictation
- (void)stopAudio {
    if (self.tapping) {
        [self.engine.inputNode removeTapOnBus:0];
        self.tapping = NO;
    }
    [self.engine stop];
}
- (void)finish:(NSString *)text error:(NSString *)error {
    if (active != self) return;
    [self stopAudio];
    [self.task cancel];
    self.task = nil;
    PLReply reply = self.reply;
    void *context = self.context;
    active = nil;
    reply(context, text.UTF8String, error.UTF8String);
}
- (void)end {
    if (active != self || self.finishing) return;
    if (!self.tapping) { [self finish:@"" error:nil]; return; }
    self.finishing = YES;
    [self stopAudio];
    [self.request endAudio];
    __weak PLDictation *weak = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5*NSEC_PER_SEC),dispatch_get_main_queue(),^{
        PLDictation *voice = weak;
        if (voice) [voice finish:voice.partial error:voice.partial.length ? nil : @"没有识别到语音"];
    });
}
- (void)record {
    if (active != self) return;
    if (!self.recognizer.supportsOnDeviceRecognition || !self.recognizer.isAvailable) {
        [self finish:nil error:@"本机暂不支持该语言的离线识别，可使用系统听写键。"];
        return;
    }
    self.engine = [AVAudioEngine new];
    AVAudioInputNode *mic = self.engine.inputNode;
    AVAudioFormat *format = [mic outputFormatForBus:0];
    if (!format.channelCount || !format.sampleRate) {
        [self finish:nil error:@"没有可用的麦克风"]; return;
    }
    SFSpeechAudioBufferRecognitionRequest *input = [SFSpeechAudioBufferRecognitionRequest new];
    input.requiresOnDeviceRecognition = YES;
    input.shouldReportPartialResults = YES;
    self.request = input;
    __weak PLDictation *weak = self;
    self.task = [self.recognizer recognitionTaskWithRequest:input resultHandler:^(SFSpeechRecognitionResult *result,NSError *error){
        dispatch_async(dispatch_get_main_queue(),^{
            PLDictation *voice = weak;
            if (!voice || voice != active) return;
            if (result) voice.partial = result.bestTranscription.formattedString;
            if (result.isFinal || error) {
                [voice finish:voice.partial error:voice.partial.length ? nil : (error.localizedDescription ?: @"没有识别到语音")];
            }
        });
    }];
    if (!self.task) { [self finish:nil error:@"无法启动语音识别"]; return; }
    [mic installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer,AVAudioTime *time) {
        [input appendAudioPCMBuffer:buffer];
    }];
    self.tapping = YES;
    NSError *error = nil;
    if (![self.engine startAndReturnError:&error]) {
        [self finish:nil error:error.localizedDescription ?: @"录音失败"]; return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 55*NSEC_PER_SEC),dispatch_get_main_queue(),^{[weak end];});
}
- (void)begin:(BOOL)english {
    self.recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:english ? @"en-US" : @"zh-CN"]];
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        dispatch_async(dispatch_get_main_queue(),^{
            if (active != self) return;
            if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                [self finish:nil error:@"请在系统设置里允许语音识别"];return;
            }
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted){
                dispatch_async(dispatch_get_main_queue(),^{
                    if (active != self) return;
                    if (!granted) { [self finish:nil error:@"请在系统设置里允许麦克风访问"];return; }
                    @try { [self record]; }
                    @catch (NSException *exception) { [self finish:nil error:@"无法打开当前音频设备"]; }
                });
            }];
        });
    }];
}
@end

void pl_listen(void *context, PLReply reply, int english) {
    dispatch_async(dispatch_get_main_queue(),^{
        if (active) { reply(context,NULL,"已有听写正在进行"); return; }
        active = [PLDictation new];
        active.context = context;
        active.reply = reply;
        [active begin:english != 0];
    });
}
void pl_stop(int cancel) {
    dispatch_async(dispatch_get_main_queue(),^{
        if (cancel) [active finish:@"" error:nil]; else [active end];
    });
}
