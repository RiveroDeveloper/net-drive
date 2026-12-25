#include "protocol.h"
#include <string.h>
#include <stdio.h>

#include "logger.h"
#define printf(...) log_printf(__VA_ARGS__)


void create_message(ProtocolMessage *msg, const char *action, const char *data) {
    strncpy(msg->header, "PTT", 3);
    msg->header[3] = '\0';
    
    strncpy(msg->action, action, 11);
    msg->action[11] = '\0';
    
    strncpy(msg->data, data, 149);
    msg->data[149] = '\0';
    
    strncpy(msg->footer, "END", 3);
    msg->footer[3] = '\0';
}

void serialize_message(ProtocolMessage msg, char *buffer) {
    char action_padded[13];
    snprintf(action_padded, sizeof(action_padded), "%-12s", msg.action);
    action_padded[12] = '\0';
    
    char data_padded[151];
    snprintf(data_padded, sizeof(data_padded), "%-150s", msg.data);
    data_padded[150] = '\0';
    
    snprintf(buffer, 170, "PTT%s%sEND", action_padded, data_padded);
}

static void copy_trimmed(char *to, size_t size, const char *from, int len) {
    while (len > 0 && (from[len - 1] == ' ' || from[len - 1] == '\0')) len--;
    if (len > (int)size - 1) len = size - 1;
    memcpy(to, from, len);
    to[len] = '\0';
}

/*
 * Takes the first message out of a stream buffer (NUL-terminated at buffer[len]).
 * Returns the bytes used, 0 if the message is still incomplete, or minus the
 * bytes to throw away if they are not a message. Unpadded messages are accepted.
 */
int next_message(const char *buffer, int len, ProtocolMessage *msg) {
    if (len == 0) return 0;
    if (strncmp(buffer, "PTT", len < 3 ? len : 3) != 0) {
        const char *start = strstr(buffer + 1, "PTT");
        return start ? -(int)(start - buffer) : -len;
    }

    int size = 0;
    if (len >= FRAME_SIZE && memcmp(buffer + FRAME_SIZE - 3, "END", 3) == 0) {
        size = FRAME_SIZE;
    } else if (len > 15) {
        const char *end = strstr(buffer + 15, "END");
        if (end && end - buffer < FRAME_SIZE) size = end - buffer + 3;
    }
    if (size == 0) return len >= FRAME_SIZE ? -3 : 0;

    copy_trimmed(msg->action, sizeof(msg->action), buffer + 3, 12);
    copy_trimmed(msg->data, sizeof(msg->data), buffer + 15, size - 18);
    return size;
}

void parse_login_data(const char *data, char *username, char *password) {
    const char *semicolon = strchr(data, ';');
    
    if (semicolon) {
        int username_len = semicolon - data;
        if (username_len > 31) username_len = 31;
        
        strncpy(username, data, username_len);
        username[username_len] = '\0';
        
        const char *pwd_start = semicolon + 1;
        int pwd_len = 0;
        while (pwd_start[pwd_len] && pwd_start[pwd_len] != ' ' && 
               pwd_start[pwd_len] != '\n' && pwd_start[pwd_len] != '\r' && 
               pwd_start[pwd_len] != '\0' && pwd_len < 63) {
            password[pwd_len] = pwd_start[pwd_len];
            pwd_len++;
        }
        password[pwd_len] = '\0';
    } else {
        printf("[PARSE_LOGIN] No ';' in data\n");
        username[0] = '\0';
        password[0] = '\0';
    }
}
