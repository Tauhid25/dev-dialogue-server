const express = require("express");
const cors = require("cors");
require("dotenv").config();
const { ObjectId } = require("mongodb");

const app = express();
const port = process.env.PORT || 3000;

const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

app.use(cors());
app.use(express.json());

// mongodb connection setup

const { MongoClient, ServerApiVersion } = require("mongodb");
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.7n7tktz.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    await client.connect();

    // Database and collection setup

    const postsCollection = client.db("devDialogueDB").collection("posts");
    const commentsCollection = client
      .db("devDialogueDB")
      .collection("comments");
    const announcementsCollection = client
      .db("devDialogueDB")
      .collection("announcements");
    const usersCollection = client.db("devDialogueDB").collection("users");
    const tagsCollection = client.db("devDialogueDB").collection("tags");

    // get all posts
    app.get("/posts", async (req, res) => {
      try {
        const { sort = "new", tag, page = 1, limit = 5 } = req.query;

        const filter = {};
        if (tag) {
          filter.tags = tag; // correct field is `tags`, not `tag`
        }

        const skip = (parseInt(page) - 1) * parseInt(limit);

        const pipeline = [
          { $match: filter },

          {
            $addFields: {
              voteDifference: { $subtract: ["$upVote", "$downVote"] },
              commentCount: { $size: { $ifNull: ["$comments", []] } }, // ✅ count embedded comments safely
            },
          },
          {
            $sort:
              sort === "popular" ? { voteDifference: -1 } : { createdAt: -1 },
          },
          { $skip: skip },
          { $limit: parseInt(limit) },
          {
            $project: {
              comments: 0, // ✅ hide full comments array
            },
          },
        ];

        const posts = await postsCollection.aggregate(pipeline).toArray();
        res.send(posts);
      } catch (error) {
        console.error("Error fetching posts:", error);
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    // get post search  by tag
    app.get("/posts/search", async (req, res) => {
      try {
        const tag = req.query.tag;
        if (!tag) {
          return res.status(400).json({ message: "Tag is required" });
        }

        const matchedPosts = await postsCollection
          .find({ tags: { $in: [tag] } })
          .sort({ createdAt: -1 })
          .toArray();

        res.status(200).json(matchedPosts);
      } catch (error) {
        console.error("Error during tag search:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // get featured posts

    app.get("/posts/featured", async (req, res) => {
      try {
        const limit = parseInt(req.query.limit) || 3;

        const posts = await postsCollection
          .aggregate([
            {
              $addFields: {
                voteScore: { $subtract: ["$upVote", "$downVote"] },
              },
            },
            { $sort: { voteScore: -1, createdAt: -1 } },
            { $limit: limit },
            {
              $lookup: {
                from: "comments",
                localField: "title",
                foreignField: "postTitle",
                as: "comments",
              },
            },
            {
              $addFields: {
                commentCount: { $size: "$comments" },
              },
            },
            {
              $project: {
                comments: 0, // exclude comments array
              },
            },
          ])
          .toArray();

        res.status(200).json(posts);
      } catch (error) {
        console.error("Error fetching featured posts:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    });

    // get top contributors
    app.get("/users/top-contributors", async (req, res) => {
      try {
        const users = await postsCollection
          .aggregate([
            {
              $group: {
                _id: "$authorEmail",
                name: { $first: "$authorName" },
                photoURL: { $first: "$authorImage" },
                upVotes: { $sum: "$upVote" },
              },
            },
            { $sort: { upVotes: -1 } },
            { $limit: 3 },
          ])
          .toArray();

        res.status(200).json(users);
      } catch (err) {
        console.error("Top contributor error:", err);
        res.status(500).json({ message: "Failed to load contributors" });
      }
    });

    // get  posts for my profile

    app.get("/posts/my-profile", async (req, res) => {
      try {
        const { email } = req.query;

        if (!email) {
          return res.status(400).json({ message: "Missing email in query" });
        }

        // Get user membership info
        const user = await usersCollection.findOne({ email });
        const membership = user?.membership || "bronze"; // default to bronze if not found

        // Get user's posts
        const userPosts = await postsCollection
          .find({ authorEmail: email })
          .sort({ createdAt: -1 })
          .toArray();

        // Add membership to each post
        const enrichedPosts = userPosts.map((post) => ({
          ...post,
          membership,
        }));

        res.status(200).json(enrichedPosts);
      } catch (error) {
        console.error("Error fetching user posts:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    });

    // get all posts by user
    app.get("/posts/my-posts", async (req, res) => {
      try {
        const { email, page = 1, limit = 5 } = req.query;

        if (!email) {
          return res.status(400).json({ message: "Missing email in query" });
        }

        const pageNumber = parseInt(page);
        const limitNumber = parseInt(limit);
        const skip = (pageNumber - 1) * limitNumber;

        const total = await postsCollection.countDocuments({
          authorEmail: email,
        });
        const posts = await postsCollection
          .find({ authorEmail: email })
          .sort({ createdAt: -1 }) // optional
          .skip(skip)
          .limit(limitNumber)
          .toArray();

        res.status(200).json({ posts, total });
      } catch (err) {
        console.error("Failed to fetch posts:", err);
        res.status(500).json({ message: "Server error" });
      }
    });

    // api for getting post count by author email
    app.get("/posts/count", async (req, res) => {
      try {
        const email = req.query.email;

        if (!email) {
          return res.status(400).json({ message: "Email is required" });
        }

        const count = await postsCollection.countDocuments({
          authorEmail: email,
        });
        res.status(200).json({ count });
      } catch (error) {
        console.error("Error getting post count:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    app.get("/posts/:id", async (req, res) => {
      try {
        const postId = req.params.id;
        if (!ObjectId.isValid(postId)) {
          return res.status(400).json({ message: "Invalid post ID" });
        }

        const post = await postsCollection.findOne({
          _id: new ObjectId(postId),
        });

        if (!post) {
          return res.status(404).json({ message: "Post not found" });
        }

        res.status(200).json(post);
      } catch (error) {
        console.error("Error fetching post details:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // api for getting user
    app.get("/users", async (req, res) => {
      const email = req.query.email;
      if (!email) return res.status(400).json({ message: "Email is required" });

      const user = await usersCollection.findOne({ email });
      if (!user) return res.status(404).json({ message: "User not found" });

      res.json(user);
    });

    // Example: /users/:email/role
    app.get("/users/:email/role", async (req, res) => {
      try {
        const email = req.params.email;
        if (!email) {
          return res.status(400).json({ message: "Missing email" });
        }

        const user = await usersCollection.findOne({ email });

        if (!user) {
          return res.status(404).json({ message: "User not found" });
        }

        res.status(200).json({ role: user.role || "user" });
      } catch (error) {
        console.error("Error fetching user role:", error);
        res.status(500).json({ message: "Server error" });
      }
    });

    // // api for posting user
    app.post("/users", async (req, res) => {
      const user = req.body;
      console.log("Received user data:", user);

      if (!user?.email) {
        return res.status(400).json({ message: "Email is required" });
      }

      try {
        const existingUser = await usersCollection.findOne({
          email: user.email,
        });

        if (existingUser) {
          return res.status(200).json({ message: "User already exists" });
        }

        // Add default role and membership
        user.role = "user";
        user.membership = "Bronze";
        user.createdAt = new Date();

        const result = await usersCollection.insertOne(user);
        res
          .status(201)
          .json({ message: "User saved", insertedId: result.insertedId });
      } catch (err) {
        res.status(500).json({ message: "Failed to save user" });
      }
    });

    // tag fetch

    app.get("/tags", async (req, res) => {
      try {
        const tags = await tagsCollection.find().toArray();
        res.send(tags.map((tag) => tag.name)); // just return tag names
      } catch (err) {
        res.status(500).send({ message: "Failed to load tags" });
      }
    });

    // Add new post
    app.post("/posts", async (req, res) => {
      try {
        const post = req.body;

        // Basic validation
        if (
          !post.title ||
          !post.description ||
          !post.authorEmail ||
          !Array.isArray(post.tags) ||
          post.tags.length === 0
        ) {
          return res.status(400).json({ message: "Missing required fields" });
        }

        const result = await postsCollection.insertOne(post);

        res.status(201).json({
          message: "Post created successfully",
          insertedId: result.insertedId,
        });
      } catch (error) {
        console.error("Error adding post:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // api for getting announcements

    app.get("/announcements/count", async (req, res) => {
      try {
        const count = await announcementsCollection.countDocuments();
        res.json({ count });
      } catch (err) {
        res.status(500).json({ error: "Failed to fetch count" });
      }
    });

    // api for posting announcements
    app.post("/announcements", async (req, res) => {
      try {
        const announcement = req.body;

        // Basic validation
        if (!announcement?.title || !announcement?.description) {
          return res
            .status(400)
            .json({ message: "Title and message are required." });
        }

        // Add a timestamp
        announcement.createdAt = new Date();

        const result = await announcementsCollection.insertOne(announcement);

        res.status(201).json({
          message: "Announcement created successfully",
          insertedId: result.insertedId,
        });
      } catch (error) {
        console.error("Error creating announcement:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    app.get("/announcements", async (req, res) => {
      const announcements = await announcementsCollection.find().toArray();
      res.send(announcements);
    });

    // get api for users
    app.get("/admin/users", async (req, res) => {
      try {
        const { search = "", page = 1, limit = 5 } = req.query;

        const pageNumber = parseInt(page);
        const pageLimit = parseInt(limit);

        const filter = search
          ? {
              name: { $regex: search, $options: "i" },
            }
          : {};

        const total = await usersCollection.countDocuments(filter);

        const users = await usersCollection
          .find(filter)
          .skip((pageNumber - 1) * pageLimit)
          .limit(pageLimit)
          .toArray();

        res.json({ users, total });
      } catch (error) {
        res.status(500).json({ message: "Server error" });
      }
    });

    // Admin stats route
    app.get("/admin/stats", async (req, res) => {
      try {
        const [postCount, commentCount, userCount] = await Promise.all([
          postsCollection.countDocuments(),
          commentsCollection.countDocuments(),
          usersCollection.countDocuments(),
        ]);
        res.json({ postCount, commentCount, userCount });
      } catch (err) {
        console.error("Error fetching admin stats:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // Add new tag
    app.post("/tags", async (req, res) => {
      const { name } = req.body;
      if (!name) return res.status(400).json({ message: "Tag name required" });

      try {
        const exists = await tagsCollection.findOne({ name });
        if (exists)
          return res.status(400).json({ message: "Tag already exists" });

        await tagsCollection.insertOne({ name });
        res.status(201).json({ message: "Tag added" });
      } catch (err) {
        res.status(500).json({ message: "Failed to add tag" });
      }
    });

    // post vote
    app.patch("/posts/:id/:type", async (req, res) => {
      const { id, type } = req.params;

      if (!["upVote", "downVote"].includes(type)) {
        return res.status(400).json({ message: "Invalid vote type" });
      }

      try {
        const result = await postsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $inc: { [type]: 1 } }
        );

        if (result.modifiedCount === 0) {
          return res
            .status(404)
            .json({ message: "Post not found or not updated" });
        }

        res.status(200).json({ message: `${type} added successfully` });
      } catch (err) {
        console.error("Vote error:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // GET all reported comments
    app.get("/comments/reported", async (req, res) => {
      try {
        const reports = await commentsCollection
          .find({ reported: true })
          .toArray();
        res.status(200).json(reports);
      } catch (error) {
        console.log("A", error.message);
        console.log("B", error.stack);
        console.error("Error fetching reported comments:", error);
        res.status(500).json({ message: "Failed to fetch reports" });
      }
    });

    // GET: Count of comments for a specific post
    app.get("/comments/count/:postId", async (req, res) => {
      const { postId } = req.params;

      try {
        const count = await commentsCollection.countDocuments({
          postId: new ObjectId(postId), // 🔧 Convert to ObjectId!
        });

        res.send({ count });
      } catch (error) {
        console.error("Error counting comments:", error);
        res.status(500).send({ error: "Failed to count comments" });
      }
    });

    // get comments
    app.get("/comments/:postId", async (req, res) => {
      const { postId } = req.params;

      try {
        const comments = await commentsCollection
          .find({ postId: new ObjectId(postId) })
          .sort({ createdAt: -1 })
          .toArray();

        res.send(comments);
      } catch (err) {
        console.error("Failed to fetch comments", err);
        res.status(500).json({ message: "Error fetching comments" });
      }
    });

    // post comment
    app.post("/comments", async (req, res) => {
      const { postId, commenterEmail, commenterName, comment } = req.body;
      console.log("Received comment data:", req.body);

      if (!postId || !commenterEmail || !commenterName || !comment) {
        return res.status(400).json({ message: "Missing required fields." });
      }

      const newComment = {
        postId: new ObjectId(postId), // ensure postId is saved correctly
        commenterName,
        commenterEmail,
        comment,
        createdAt: new Date(),
        reported: false,
        feedback: null,
      };

      try {
        const result = await commentsCollection.insertOne(newComment);
        res.status(201).json({
          message: "Comment added successfully.",
          insertedId: result.insertedId,
        });
      } catch (err) {
        console.error("Comment submission error:", err);
        res.status(500).json({ message: "Internal server error." });
      }
    });

    // Handle report action
    app.patch("/comments/action/:id", async (req, res) => {
      const commentId = req.params.id;
      const { action } = req.body;

      try {
        if (!["ignore", "warn", "delete"].includes(action)) {
          return res.status(400).json({ message: "Invalid action" });
        }

        const commentObjectId = new ObjectId(commentId);

        let result;
        if (action === "delete") {
          result = await commentsCollection.deleteOne({ _id: commentObjectId });
        } else if (action === "warn") {
          // In real apps, you'd send a warning via email or flag the user
          result = await commentsCollection.updateOne(
            { _id: commentObjectId },
            { $set: { warned: true, reported: false } }
          );
        } else if (action === "ignore") {
          result = await commentsCollection.updateOne(
            { _id: commentObjectId },
            { $set: { reported: false } }
          );
        }

        res.status(200).json({ message: `Action '${action}' applied` });
      } catch (error) {
        console.error("Error handling report:", error);
        res.status(500).json({ message: "Failed to handle report" });
      }
    });

    // PATCH to report a comment
    app.patch("/comments/report/:commentId", async (req, res) => {
      const { commentId } = req.params;
      const { feedback } = req.body;

      if (!feedback) {
        return res.status(400).json({ message: "Feedback is required." });
      }

      try {
        const result = await commentsCollection.updateOne(
          { _id: new ObjectId(commentId) },
          {
            $set: {
              reported: true,
              reportedAt: new Date(),
              feedback,
            },
          }
        );

        if (result.modifiedCount > 0) {
          res.status(200).json({ message: "Comment reported successfully." });
        } else {
          res
            .status(404)
            .json({ message: "Comment not found or already reported." });
        }
      } catch (err) {
        console.error("Failed to report comment:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // Stripe payment intent creation
    app.post("/create-checkout-session", async (req, res) => {
      const { email } = req.body;

      try {
        const session = await stripe.checkout.sessions.create({
          payment_method_types: ["card"],
          mode: "payment",
          line_items: [
            {
              price_data: {
                currency: "usd",
                product_data: {
                  name: "Gold Membership – DevDialogue",
                  description: "Unlock unlimited posts & a Gold Badge.",
                },
                unit_amount: 10000, // $100 = 10000 cents
              },
              quantity: 1,
            },
          ],
          customer_email: email,
          success_url: "http://localhost:5173/success",
          cancel_url: "http://localhost:5173/membership",
        });

        res.send({ id: session.id });
      } catch (err) {
        console.error("Stripe Error:", err);
        res.status(500).json({ error: "Failed to create checkout session" });
      }
    });

    // membership upgrade
    app.patch("/users/membership", async (req, res) => {
      const { email } = req.body;
      try {
        const result = await client
          .db("devDialogueDB")
          .collection("users")
          .updateOne(
            { email },
            { $set: { membership: "gold", role: "member" } }
          );
        console.log(result);
        res.send(result);
      } catch (err) {
        res.status(500).send({ error: "Failed to upgrade membership" });
      }
    });

    // PATCH: /users/role
    app.patch("/users/:id", async (req, res) => {
      const userId = req.params.id;
      console.log("Promoting user to admin:", userId);
      try {
        const result = await usersCollection.updateOne(
          { _id: new ObjectId(userId) },
          { $set: { role: "admin" } }
        );

        if (result.modifiedCount > 0) {
          res
            .status(200)
            .json({ message: "User promoted to admin successfully" });
        } else {
          res
            .status(404)
            .json({ message: "User not found or already an admin" });
        }
      } catch (error) {
        console.error("Error making user admin:", error);
        res.status(500).json({ message: "Server error" });
      }
    });

    // DELETE /posts/:id
    app.delete("/posts/:id", async (req, res) => {
      const postId = req.params.id;

      try {
        const result = await postsCollection.deleteOne({
          _id: new ObjectId(postId),
        });

        if (result.deletedCount === 1) {
          res.status(200).json({ message: "Post deleted successfully" });
        } else {
          res.status(404).json({ message: "Post not found" });
        }
      } catch (error) {
        console.error("Error deleting post:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // Send a ping to confirm a successful connection
    // await client.db("admin").command({ ping: 1 });
    // console.log(
    //   "Pinged your deployment. You successfully connected to MongoDB!"
    // );
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("DevDialogue server is getting ready now.");
});

app.listen(port, () => {
  console.log(`DevDialogue server is running on port ${port}`);
});
