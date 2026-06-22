import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

const FIREBASE_PROJECT_ID = Deno.env.get("FIREBASE_PROJECT_ID");
const FIREBASE_SERVICE_ACCOUNT = Deno.env.get("FIREBASE_SERVICE_ACCOUNT");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface PushNotificationPayload {
  tokens: string[];
  title: string;
  body: string;
  data?: Record<string, string>;
}

function base64url(str: string): string {
  return btoa(str)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function getAccessToken(serviceAccount: any): Promise<string> {
  const { client_email, private_key } = serviceAccount;

  if (!private_key) {
    throw new Error("Service account missing private_key. Check FIREBASE_SERVICE_ACCOUNT secret.");
  }

  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = base64url(
    JSON.stringify({
      iss: client_email,
      sub: client_email,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
    })
  );

  const signatureInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    new TextEncoder().encode(
      private_key.replace(/\\n/g, "\n")
    ),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signatureInput));
  const signatureBase64 = base64url(String.fromCharCode(...new Uint8Array(signature)));

  const jwt = `${header}.${payload}.${signatureBase64}`;

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  const data = await response.json();
  if (data.error) {
    throw new Error(`Failed to get FCM access token: ${data.error_description || data.error}`);
  }
  return data.access_token;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // Check secrets first
    if (!FIREBASE_SERVICE_ACCOUNT) {
      console.error("FIREBASE_SERVICE_ACCOUNT secret is not configured");
      return new Response(JSON.stringify({
        error: "FIREBASE_SERVICE_ACCOUNT secret not configured",
        hint: "Add FIREBASE_SERVICE_ACCOUNT secret in Supabase Dashboard > Edge Functions > push-notifications > Settings"
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      });
    }

    if (!FIREBASE_PROJECT_ID) {
      console.error("FIREBASE_PROJECT_ID secret is not configured");
      return new Response(JSON.stringify({
        error: "FIREBASE_PROJECT_ID secret not configured",
        hint: "Add FIREBASE_PROJECT_ID secret in Supabase Dashboard > Edge Functions > push-notifications > Settings"
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      });
    }

    const payload = await req.json() as PushNotificationPayload;
    const { tokens, data: extraData } = payload;

    console.log(`Processing push request for ${tokens?.length || 0} tokens`);

    if (!tokens || tokens.length === 0) {
      return new Response(JSON.stringify({ message: "No tokens provided" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      });
    }

    const serviceAccount = JSON.parse(FIREBASE_SERVICE_ACCOUNT);
    const accessToken = await getAccessToken(serviceAccount);

    const results = await Promise.all(
      tokens.map(async (token) => {
        try {
          const res = await fetch(
            `https://fcm.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/messages:send`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${accessToken}`,
              },
              body: JSON.stringify({
                message: {
                  token,
                  notification: {
                    title: "Gushu",
                    body: "Knock Knock"
                  },
                  data: {
                    conversation_id: extraData?.conversation_id || "",
                  },
                  android: {
                    priority: "high",
                    notification: {
                      sound: "default",
                      channel_id: "default",
                      visibility: "public",
                    },
                  },
                  apns: {
                    payload: {
                      aps: {
                        sound: "default",
                        badge: 1,
                        "content-available": 1,
                      },
                    },
                  },
                },
              }),
            }
          );

          const result = await res.json();
          if (!res.ok) {
            console.error(`FCM send error for token ${token.substring(0, 10)}...:`, JSON.stringify(result));
          }
          return { success: res.ok, result };
        } catch (err) {
          console.error(`Fetch error for token ${token.substring(0, 10)}...:`, err);
          return { success: false, error: err.message };
        }
      })
    );

    return new Response(JSON.stringify({ results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 200,
    });
  } catch (error: any) {
    console.error("Critical error in push-notifications function:", error.message);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 400,
    });
  }
});
